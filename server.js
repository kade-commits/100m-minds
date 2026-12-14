const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const { Server } = require('socket.io');

const config = require('./config');
const {
  q, shapeMessage, shapeQuote, shapeIdea, shapePost, shapeComment, friendState, publicUser,
  isAdminUser, adminAccountIds, adminNameReserved
} = require('./lib/db');
const { videoSeconds } = require('./lib/media');
const { sendMail, mailEnabled } = require('./lib/mail');
const webpush = require('web-push');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 100_000 });

const VIEWS = path.join(__dirname, 'views');
const PUBLIC = path.join(__dirname, 'public');
const UPLOADS = config.uploadsDir;
fs.mkdirSync(path.join(UPLOADS, 'avatars'), { recursive: true });
fs.mkdirSync(path.join(UPLOADS, 'media'), { recursive: true });

const DEFAULT_AVATARS = fs.readdirSync(path.join(PUBLIC, 'avatars'))
  .filter((f) => f.endsWith('.svg')).sort().map((f) => `/avatars/${f}`);
const ROOM_IDS = new Set(config.rooms.map((r) => r.id));
const LEVEL_IDS = new Set(config.levels.map((l) => l.id));

// Private messages: room id is 'dm:' + the two user ids, sorted.
const dmRoomFor = (a, b) => `dm:${[a, b].sort().join(':')}`;
function dmParticipants(room) {
  if (!room.startsWith('dm:')) return null;
  const parts = room.slice(3).split(':');
  return parts.length === 2 && parts[0] && parts[1] && parts[0] !== parts[1] && dmRoomFor(parts[0], parts[1]) === room ? parts : null;
}
function canAccessRoom(room, userId) {
  if (ROOM_IDS.has(room)) return true;
  const people = dmParticipants(room);
  return Boolean(people && people.includes(userId));
}
const RESERVED = new Set(['admin', 'administrator', 'mod', 'moderator', 'system', 'everyone', 'here',
  'support', 'staff', 'official', 'team', 'root', 'null', 'undefined',
  config.appName.toLowerCase().replace(/[^a-z0-9]/g, '')]);
const USERNAME_RE = /^[a-z0-9_.]{3,20}$/i;

// ---------- helpers ----------
const scrypt = util.promisify(crypto.scrypt);
async function hashPassword(password, salt) {
  return (await scrypt(password, salt, 64)).toString('hex');
}
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

function passwordProblem(password) {
  if (password.length < 8) return 'Use at least 8 characters.';
  if (password.length > 200) return 'That password is too long.';
  return null;
}
// Hashes even when there's no such user, so timing doesn't reveal which emails have accounts.
async function passwordMatches(user, password) {
  const hash = await hashPassword(password, user ? user.salt : 'no-such-user');
  return Boolean(user) && crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.password_hash, 'hex'));
}
async function savePassword(userId, password) {
  const salt = crypto.randomBytes(16).toString('hex');
  q.setPassword.run(await hashPassword(password, salt), salt, userId);
  q.deleteUserResets.run(userId); // a new password cancels any reset links still open
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function userFromCookieHeader(header) {
  const token = parseCookies(header).sid;
  if (!token) return null;
  return q.sessionUser.get(hashToken(token), Date.now()) || null;
}

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  q.insertSession.run(hashToken(token), userId, Date.now() + SESSION_MS);
  res.cookie('sid', token, {
    httpOnly: true, sameSite: 'lax', path: '/', maxAge: SESSION_MS,
    secure: process.env.NODE_ENV === 'production'
  });
}

// Simple sliding-window limiter, keyed by IP or user id.
function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    recent.push(now);
    hits.set(key, recent);
    return recent.length <= max;
  };
}
const authLimit = limiter(12, 60_000);
const messageLimit = limiter(8, 10_000);
const uploadLimit = limiter(20, 60_000);
const quoteLimit = limiter(5, 10 * 60_000);
const requestLimit = limiter(5, 60 * 60_000);
const voteLimit = limiter(60, 60_000);
const postLimit = limiter(5, 10 * 60_000);
const commentLimit = limiter(15, 60_000);
const friendLimit = limiter(40, 60 * 60_000);
// Admins: listed by name in ADMINS, then remembered by account so renaming keeps admin (see lib/db.js).
const isAdmin = (user) => Boolean(user?.username) && isAdminUser(user);

function ageOn(dob, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  if (!m) return NaN;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCMonth() !== mo - 1 || date > now) return NaN;
  let age = now.getUTCFullYear() - y;
  const month = now.getUTCMonth() + 1;
  if (month < mo || (month === mo && now.getUTCDate() < d)) age--;
  return age;
}

// ---------- admin: who's joining, and alerts when someone signs up ----------
// What the dashboard shows for one account. Passwords never leave the database.
function adminRow(r) {
  return {
    id: r.id,
    name: r.name,
    email: r.email,
    dob: r.dob,
    age: ageOn(r.dob),
    username: r.username,
    avatar: r.avatar,
    level: r.level || null,
    joinedAt: r.created_at,
    lastSeenAt: r.last_seen_at || null,
    profileDone: Boolean(r.username),
    resetRequestedAt: r.reset_requested_at || null,
    posts: r.posts, comments: r.comments, messages: r.messages, friends: r.friends
  };
}
const adminIds = adminAccountIds;

// Push keys are made once and kept with the database, so they survive restarts and redeploys.
const vapid = (() => {
  const file = path.join(config.dataDir, 'vapid-keys.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    const keys = webpush.generateVAPIDKeys();
    fs.writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
    return keys;
  }
})();
webpush.setVapidDetails(config.siteUrl, vapid.publicKey, vapid.privateKey);

// Tell admins: live in the app (and on /admin), and as a push notification on their devices.
function notifyAdmins(event, payload, push) {
  io.to('admins').emit(event, payload);
  if (!push) return;
  const body = JSON.stringify(push);
  for (const uid of adminIds()) {
    for (const sub of q.pushSubsFor.all(uid)) {
      webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body, { TTL: 24 * 3600, urgency: 'high' })
        .catch((err) => {
          if (err.statusCode === 404 || err.statusCode === 410) q.deletePushSub.run(sub.endpoint); // device unsubscribed
          else console.error('push failed:', err.statusCode || err.message);
        });
    }
  }
}

function me(u) {
  return u && { id: u.id, name: u.name, email: u.email, username: u.username, avatar: u.avatar, level: u.level || null };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Each version of the site gets new addresses for its code and styles (…/chat.js?v=…), so browsers
// fetch the new files straight after an update instead of running an older copy for up to an hour.
// Railway passes the commit being deployed; elsewhere the server's start time does the same job.
const ASSET_VERSION = (process.env.RAILWAY_GIT_COMMIT_SHA || '').slice(0, 10) || Date.now().toString(36);

// The site's real address, e.g. https://www.100mminds.com, used to tell search engines which copy is the original.
const SITE_URL = config.siteUrl.replace(/\/+$/, '');

function render(file) {
  return fs.readFileSync(path.join(VIEWS, file), 'utf8')
    .replaceAll('{{APP_NAME}}', () => escapeHtml(config.appName))
    .replaceAll('{{TAGLINE}}', () => escapeHtml(config.tagline))
    .replaceAll('{{AGE_MIN}}', String(config.ageMin))
    .replaceAll('{{AGE_MAX}}', String(config.ageMax))
    .replaceAll('{{SITE_URL}}', () => escapeHtml(SITE_URL))
    .replace(/((?:src|href)=")(\/(?:css|js)\/[\w.-]+\.(?:css|js))(")/g, `$1$2?v=${ASSET_VERSION}$3`);
}

function usernameProblem(username, selfId) {
  if (!USERNAME_RE.test(username)) return '3–20 characters: letters, numbers, _ or .';
  if (RESERVED.has(username.toLowerCase())) return 'That username is reserved.';
  if (adminNameReserved(username, selfId)) return 'That username is reserved.';
  const taken = q.userByUsername.get(username);
  if (taken && taken.id !== selfId) return 'That username is taken.';
  return null;
}

const clientConfig = {
  appName: config.appName,
  rooms: config.rooms,
  levels: config.levels,
  maxMessageLength: config.maxMessageLength,
  maxAttachmentsPerMessage: config.maxAttachmentsPerMessage,
  maxUploadBytes: config.maxUploadBytes,
  maxVideoBytes: config.maxVideoBytes,
  forum: config.forum
};

// ---------- middleware ----------
app.disable('x-powered-by');
// Online, every visitor reaches the app through the host's proxy, so the connection always comes
// from the proxy. The sign-up limit needs each visitor's own address instead, or it would count
// everyone together. Railway sets RAILWAY_PROJECT_ID and overwrites X-Real-IP with the visitor's
// address at its edge; on another host, set TRUST_PROXY=1 (or the number of proxies in front).
const BEHIND_PROXY = Boolean(process.env.TRUST_PROXY || process.env.RAILWAY_PROJECT_ID);
app.set('trust proxy', BEHIND_PROXY ? Number(process.env.TRUST_PROXY) || 1 : 'loopback');
function clientIp(req) {
  const real = BEHIND_PROXY && req.get('x-real-ip');
  return real ? real.trim() : req.ip;
}
app.use((req, res, next) => {
  // Pages (not files) are always re-checked, so they point at the newest code and styles.
  if (req.method === 'GET' && !path.extname(req.path)) res.setHeader('Cache-Control', 'no-cache');
  // The host's own address (…up.railway.app) serves the same site; keep it out of search results
  // so Google lists www.100mminds.com instead.
  if (/\.up\.railway\.app$/i.test(req.get('host') || '')) res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https://i.ytimg.com",
    "media-src 'self' blob:",
    "connect-src 'self' ws: wss:",
    'frame-src https://www.youtube-nocookie.com',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'"
  ].join('; '));
  next();
});
app.use(express.json({ limit: '20kb' }));
app.use((req, res, next) => {
  req.user = userFromCookieHeader(req.headers.cookie);
  next();
});

const requireMember = (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Log in first.' });
  if (!req.user.username) return res.status(403).json({ error: 'Finish your profile first.' });
  next();
};

// ---------- uploads ----------
const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const VIDEO_TYPES = { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' };

function uploader(subdir, types, maxBytes, maxFiles) {
  return multer({
    storage: multer.diskStorage({
      destination: path.join(UPLOADS, subdir),
      filename: (req, file, cb) => cb(null, crypto.randomUUID() + types[file.mimetype])
    }),
    limits: { fileSize: maxBytes, files: maxFiles, fields: 10 },
    fileFilter: (req, file, cb) => {
      if (types[file.mimetype]) cb(null, true);
      else cb(Object.assign(new Error('Only images (JPG, PNG, WEBP, GIF) and videos (MP4, WEBM, MOV) are allowed.'), { status: 415 }));
    }
  });
}
const avatarUpload = uploader('avatars', IMAGE_TYPES, config.maxAvatarBytes, 1);
// Videos may be bigger than photos; photos over their own limit are turned away after upload.
const mediaUpload = uploader('media', { ...IMAGE_TYPES, ...VIDEO_TYPES },
  Math.max(config.maxUploadBytes, config.maxVideoBytes), config.maxAttachmentsPerMessage);

// Run a multer middleware and turn its errors into JSON.
const withUpload = (mw) => (req, res, next) => mw(req, res, (err) => {
  if (!err) return next();
  const message = err.code === 'LIMIT_FILE_SIZE' ? 'That file is too big.'
    : err.code === 'LIMIT_FILE_COUNT' ? 'Too many files at once.'
      : err.message || 'Upload failed.';
  res.status(err.status || 400).json({ error: message });
});

// Uploaded files are for members only.
app.use('/uploads', (req, res, next) => (req.user ? next() : res.status(401).end()),
  express.static(UPLOADS, { maxAge: '7d', index: false }));

// ---------- pages ----------
app.get('/', (req, res) => res.type('html').send(render('index.html')));
// About the community: why it exists, what it stands for, what's inside, who it's for.
app.get('/about', (req, res) => {
  const levels = config.levels.map((l) => `<li title="${escapeHtml(l.hint)}"><span aria-hidden="true">${escapeHtml(l.icon)}</span>${escapeHtml(l.label)}</li>`).join('');
  res.type('html').send(render('about.html').replace('{{LEVELS}}', () => levels));
});
app.get('/setup', (req, res) => {
  if (!req.user) return res.redirect('/?login=1');
  res.type('html').send(render('setup.html'));
});
// The members' app: one page with four sections switched from the footer bar.
app.get(['/home', '/chat', '/messages', '/quotes', '/learn', '/ideas', '/forum', '/forum/:post'], (req, res) => {
  if (!req.user) return res.redirect('/?login=1');
  if (!req.user.username) return res.redirect('/setup');
  res.type('html').send(render('chat.html'));
});
// Admin dashboard: every account, signups over time, alerts. Admins only; everyone else gets "Not found".
app.get('/admin', (req, res) => {
  if (!req.user) return res.redirect('/?login=1');
  if (!isAdmin(req.user)) return res.status(404).type('text').send('Not found');
  res.type('html').send(render('admin.html'));
});
// The notification helper must never be stale, so browsers always re-check it.
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC, 'sw.js'));
});

// Members' requests, readable only by the usernames in config.admins.
app.get('/requests', (req, res) => {
  if (!req.user) return res.redirect('/?login=1');
  if (!isAdmin(req.user)) return res.status(404).type('text').send('Not found');
  const levels = new Map(config.levels.map((l) => [l.id, l]));
  const rows = q.allRequests.all().map((r) => {
    const lvl = levels.get(r.level);
    const when = new Date(r.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    return `<li class="req">
      <p class="req-text">${escapeHtml(r.text)}</p>
      <div class="req-meta mono"><strong>▲ ${r.votes} vote${r.votes === 1 ? '' : 's'}</strong> · ${escapeHtml(r.username || 'former member')}${lvl ? ` · ${escapeHtml(lvl.icon + ' ' + lvl.label)}` : ''} · ${escapeHtml(when)}</div>
    </li>`;
  }).join('');
  const count = rows ? q.allRequests.all().length : 0;
  res.type('html').send(render('requests.html')
    .replace('{{COUNT}}', () => `${count} idea${count === 1 ? '' : 's'}`)
    .replace('{{ROWS}}', () => rows || '<li class="req-empty">No requests yet.</li>'));
});

// For search engines: which pages to read, and the list of public pages.
// Members' pages need a login, so there's nothing there for a search engine to see.
app.get('/robots.txt', (req, res) => {
  res.type('text').send([
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /uploads/',
    ...['/setup', '/home', '/chat', '/messages', '/quotes', '/learn', '/ideas', '/forum'].map((p) => `Disallow: ${p}`),
    '',
    `Sitemap: ${SITE_URL}/sitemap.xml`,
    ''
  ].join('\n'));
});
app.get('/sitemap.xml', (req, res) => {
  const urls = ['/', '/about'].map((p) => `  <url><loc>${escapeHtml(SITE_URL + p)}</loc></url>`).join('\n');
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
});

app.use(express.static(PUBLIC, { index: false, maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));

// ---------- auth API ----------
app.get('/api/me', (req, res) => res.json({ user: me(req.user) }));

app.get('/api/stats', (req, res) => {
  res.json({ members: q.memberCount.get().n, online: online.size, freeSpots: config.freeSpots });
});

// Quick "is it up?" check for the host (and for confirming a deploy went live).
app.get('/healthz', (req, res) => {
  q.memberCount.get(); // touches the database, so a broken disk shows up here
  res.type('text').send('ok');
});

app.post('/api/signup', async (req, res) => {
  if (!authLimit(clientIp(req))) return res.status(429).json({ error: 'Too many attempts. Try again in a minute.' });
  const name = String(req.body?.name ?? '').trim().replace(/\s+/g, ' ');
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const dob = String(req.body?.dob ?? '');

  const errors = {};
  if (!name || name.length > 50) errors.name = 'Enter your name (up to 50 characters).';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email.';
  if (passwordProblem(password)) errors.password = passwordProblem(password);
  const age = ageOn(dob);
  if (Number.isNaN(age)) errors.dob = 'Enter your date of birth.';
  else if (age < config.ageMin || age > config.ageMax) {
    errors.dob = `${config.appName} is only for ages ${config.ageMin}–${config.ageMax}.`;
  }
  if (Object.keys(errors).length) return res.status(400).json({ errors });
  if (q.userByEmail.get(email)) {
    return res.status(409).json({ errors: { email: 'That email already has an account. Log in instead.' } });
  }

  const id = crypto.randomUUID();
  const salt = crypto.randomBytes(16).toString('hex');
  q.insertUser.run(id, name, email, await hashPassword(password, salt), salt, dob, Date.now());
  startSession(res, id);
  res.json({ user: me(q.userById.get(id)), next: '/setup' });

  const accounts = q.accountCount.get().n;
  notifyAdmins('admin:signup', adminRow(q.adminMember.get(id)), {
    title: 'New signup 🎉',
    body: `${name.split(' ')[0]}, ${age} just joined · ${accounts} account${accounts === 1 ? '' : 's'}, ${Math.max(0, config.freeSpots - q.memberCount.get().n)} free spots left`,
    url: '/admin',
    tag: `signup-${id}`
  });
});

app.post('/api/login', async (req, res) => {
  if (!authLimit(clientIp(req))) return res.status(429).json({ error: 'Too many attempts. Try again in a minute.' });
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const password = String(req.body?.password ?? '');
  const user = q.userByEmail.get(email);
  if (!(await passwordMatches(user, password))) {
    return res.status(401).json({ error: 'That email and password don’t match.' });
  }
  startSession(res, user.id);
  res.json({ user: me(user), next: user.username ? '/home' : '/setup' });
});

app.post('/api/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie).sid;
  if (token) q.deleteSession.run(hashToken(token));
  res.clearCookie('sid', { path: '/' });
  res.json({ ok: true });
});

// ---------- passwords: change, forgot, reset ----------
// Log a member out on every device, or every device but this browser. Their open app tabs are cut off
// too, and drop to the login page when they try to reconnect.
async function signOutEverywhere(userId, keepToken) {
  if (keepToken) q.deleteOtherSessions.run(userId, hashToken(keepToken));
  else q.deleteUserSessions.run(userId);
  for (const s of await io.in(`user:${userId}`).fetchSockets()) {
    if (!keepToken || parseCookies(s.handshake.headers.cookie).sid !== keepToken) s.disconnect(true);
  }
}

const RESET_EMAIL_MS = 60 * 60_000; // a link sent by email works for an hour
const RESET_ADMIN_MS = 24 * 3600_000; // a link an admin passes on by hand works for a day
// Links always use the site's real address, never the address a request claims to be for, so nobody
// can get a reset email pointing at their own site. Only on this computer do they point here instead.
function linkBase(req) {
  const host = req.get('host') || '';
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ? `${req.protocol}://${host}` : SITE_URL;
}
function makeResetLink(req, userId, madeBy) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  q.insertReset.run(hashToken(token), userId, now, now + (madeBy === 'admin' ? RESET_ADMIN_MS : RESET_EMAIL_MS), madeBy);
  return `${linkBase(req)}/reset?token=${token}`;
}
const validReset = (token) => (token && token.length <= 100 ? q.resetByToken.get(hashToken(token), Date.now()) : null);

function resetEmail(user, link) {
  const first = user.name.split(' ')[0];
  const subject = `Reset your ${config.appName} password`;
  const text = `Hi ${first},\n\nSomeone asked to reset the password for your ${config.appName} account. If it was you, set a new one here:\n\n${link}\n\nThe link works once, for the next hour. If you didn't ask for this, ignore this email and your password stays the same.\n\n${config.appName}\n`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#141210;max-width:480px">
  <p>Hi ${escapeHtml(first)},</p>
  <p>Someone asked to reset the password for your ${escapeHtml(config.appName)} account. If it was you, set a new one here:</p>
  <p style="margin:28px 0"><a href="${escapeHtml(link)}" style="background:#141210;color:#e9e5dc;padding:12px 20px;border-radius:4px;text-decoration:none;font-weight:bold">Set a new password</a></p>
  <p style="color:#555;font-size:14px">The link works once, for the next hour. If you didn't ask for this, ignore this email and your password stays the same.</p>
  <p style="color:#555;font-size:14px">${escapeHtml(config.appName)}</p>
</div>`;
  return { to: user.email, subject, text, html };
}

// Change password while logged in: needs the current one. Other devices are logged out.
const changePasswordLimit = limiter(6, 10 * 60_000);
app.post('/api/password', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Log in first.' });
  if (!changePasswordLimit(req.user.id)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes and try again.' });
  const current = String(req.body?.current ?? '');
  const password = String(req.body?.password ?? '');
  if (!(await passwordMatches(req.user, current))) {
    return res.status(400).json({ errors: { current: 'That’s not your current password.' } });
  }
  const problem = passwordProblem(password) || (password === current ? 'That’s the password you have now. Pick a new one.' : null);
  if (problem) return res.status(400).json({ errors: { password: problem } });
  await savePassword(req.user.id, password);
  await signOutEverywhere(req.user.id, parseCookies(req.headers.cookie).sid);
  res.json({ ok: true });
});

// Forgot password: email a one-time link, or, until email is set up, ask the admins to send one.
// The answer is the same whether or not the email has an account, so it can't be used to look people up.
const forgotLimit = limiter(3, 60 * 60_000);
app.post('/api/password/forgot', (req, res) => {
  if (!authLimit(clientIp(req))) return res.status(429).json({ error: 'Too many attempts. Try again in a minute.' });
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ errors: { email: 'Enter a valid email.' } });
  }
  res.json({ ok: true, emailed: mailEnabled });

  const user = q.userByEmail.get(email);
  if (!user || !forgotLimit(email)) return;
  if (mailEnabled) {
    sendMail(resetEmail(user, makeResetLink(req, user.id, 'email')));
    return;
  }
  q.markResetRequested.run(Date.now(), user.id);
  const who = user.username ? `@${user.username}` : user.name.split(' ')[0];
  notifyAdmins('admin:member', adminRow(q.adminMember.get(user.id)), {
    title: 'Password reset request',
    body: `${who} can’t log in and asked for a reset link. Open the dashboard to send one.`,
    url: '/admin',
    tag: `reset-${user.id}`
  });
});

// The page a reset link opens.
app.get('/reset', (req, res) => {
  const reset = validReset(String(req.query.token ?? ''));
  const user = reset && q.userById.get(reset.user_id);
  res.setHeader('Referrer-Policy', 'no-referrer'); // the link's secret never leaves in a Referer header
  res.setHeader('X-Robots-Tag', 'noindex');
  res.type('html').send(render('reset.html')
    .replace('{{STATE}}', user ? 'valid' : 'expired')
    .replace('{{WHO}}', () => (user ? escapeHtml(user.username ? `@${user.username}` : user.name.split(' ')[0]) : ''))
    .replace('{{EMAIL}}', () => (user ? escapeHtml(user.email) : '')));
});

// Set a new password from a reset link. The link stops working, every device is logged out,
// and this browser is logged in.
app.post('/api/password/reset', async (req, res) => {
  if (!authLimit(clientIp(req))) return res.status(429).json({ error: 'Too many attempts. Try again in a minute.' });
  const password = String(req.body?.password ?? '');
  const reset = validReset(String(req.body?.token ?? ''));
  if (!reset) return res.status(410).json({ expired: true, error: 'This link has expired or was already used.' });
  const problem = passwordProblem(password);
  if (problem) return res.status(400).json({ errors: { password: problem } });
  q.deleteUserResets.run(reset.user_id); // one use only, and any other links for this account stop working too
  await savePassword(reset.user_id, password);
  await signOutEverywhere(reset.user_id);
  startSession(res, reset.user_id);
  const user = q.userById.get(reset.user_id);
  res.json({ ok: true, next: user.username ? '/home' : '/setup' });
  notifyAdmins('admin:member', adminRow(q.adminMember.get(user.id))); // clears "asked for a reset" on the dashboard
});

// ---------- profile API ----------
app.get('/api/profile-options', (req, res) => res.json({ avatars: DEFAULT_AVATARS, levels: config.levels }));

app.get('/api/username-available', (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Log in first.' });
  const username = String(req.query.u ?? '').trim();
  const problem = usernameProblem(username, req.user.id);
  res.json({ available: !problem, reason: problem });
});

app.post('/api/profile', (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Log in first.' });
  next();
}, withUpload(avatarUpload.single('avatar')), (req, res) => {
  const user = req.user;
  const discard = () => req.file && fs.rm(req.file.path, { force: true }, () => {});
  const username = String(req.body?.username ?? '').trim();
  const level = String(req.body?.level ?? '');

  const problem = usernameProblem(username, user.id);
  if (problem) { discard(); return res.status(400).json({ errors: { username: problem } }); }
  if (!LEVEL_IDS.has(level)) { discard(); return res.status(400).json({ errors: { level: 'Pick the level that fits you best.' } }); }

  let avatar = user.avatar;
  if (req.file) avatar = `/uploads/avatars/${req.file.filename}`;
  else if (req.body?.defaultAvatar) {
    if (!DEFAULT_AVATARS.includes(req.body.defaultAvatar)) return res.status(400).json({ errors: { avatar: 'Pick one of the avatars.' } });
    avatar = req.body.defaultAvatar;
  }
  if (!avatar) return res.status(400).json({ errors: { avatar: 'Upload a photo or pick an avatar.' } });

  const firstTime = !user.username;
  try {
    q.updateProfile.run(username, avatar, level, user.id);
  } catch (err) {
    discard();
    if (String(err.message).includes('UNIQUE')) return res.status(400).json({ errors: { username: 'That username is taken.' } });
    throw err;
  }
  const updated = q.userById.get(user.id);

  // The dashboard row updates live: username, picture, level, "profile done".
  io.to('admins').emit('admin:member', adminRow(q.adminMember.get(user.id)));
  if (firstTime) {
    io.emit('member:join', publicUser(updated));
    const room = config.rooms[0].id;
    const info = q.insertMessage.run(room, user.id, 'join', '', '[]', Date.now());
    io.to(room).emit('message:new', shapeMessage(q.messageById.get(info.lastInsertRowid)));
  } else {
    io.emit('member:update', publicUser(updated));
  }
  res.json({ user: me(updated), next: '/home' });
});

// ---------- chat API ----------
app.post('/api/upload', requireMember, (req, res, next) => {
  if (!uploadLimit(req.user.id)) return res.status(429).json({ error: 'Slow down a little — too many uploads.' });
  next();
}, withUpload(mediaUpload.array('files', config.maxAttachmentsPerMessage)), (req, res) => {
  const uploaded = req.files || [];
  const tooBig = uploaded.find((f) => !f.mimetype.startsWith('video/') && f.size > config.maxUploadBytes);
  if (tooBig) {
    for (const f of uploaded) fs.rm(f.path, { force: true }, () => {});
    return res.status(413).json({ error: `Photos can be up to ${Math.round(config.maxUploadBytes / 1048576)} MB.` });
  }
  const files = uploaded.map((f) => {
    const id = crypto.randomUUID();
    const kind = f.mimetype.startsWith('video/') ? 'video' : 'image';
    const url = `/uploads/media/${f.filename}`;
    const name = path.basename(f.originalname).slice(0, 120) || 'file';
    const duration = kind === 'video' ? videoSeconds(f.path, f.mimetype) : null;
    q.insertUpload.run(id, req.user.id, url, kind, name, f.size, duration, Date.now());
    return { id, url, kind, name, size: f.size, duration };
  });
  res.json({ files });
});

// ---------- admin API (only for usernames in ADMINS / config.admins) ----------
const requireAdmin = (req, res, next) => (isAdmin(req.user) ? next() : res.status(404).json({ error: 'Not found.' }));

app.get('/api/admin/overview', requireAdmin, (req, res) => {
  res.json({
    members: q.adminMembers.all().map(adminRow),
    online: [...online.keys()],
    freeSpots: config.freeSpots,
    levels: config.levels,
    now: Date.now()
  });
});

// A one-time link that lets a member set a new password, for an admin to send them by hand.
// Admins can't make one for another admin's account.
app.post('/api/admin/reset-link', requireAdmin, (req, res) => {
  const user = q.userById.get(String(req.body?.userId ?? ''));
  if (!user) return res.status(404).json({ error: 'That account no longer exists.' });
  if (isAdmin(user) && user.id !== req.user.id) return res.status(403).json({ error: 'Other admins reset their own passwords.' });
  res.json({ link: makeResetLink(req, user.id, 'admin'), hours: RESET_ADMIN_MS / 3600_000 });
});

// Spreadsheet of every account (opens in Excel, Numbers or Google Sheets).
app.get('/api/admin/members.csv', requireAdmin, (req, res) => {
  const levels = new Map(config.levels.map((l) => [l.id, l.label]));
  const when = (ts) => (ts ? new Date(ts).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : '');
  // Quote every cell; neutralise cells a spreadsheet would treat as a formula.
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const head = ['Joined', 'Name', 'Email', 'Age', 'Date of birth', 'Username', 'Level', 'Profile finished',
    'Last active', 'Forum posts', 'Forum comments', 'Chat messages', 'Friends'];
  const rows = q.adminMembers.all().map(adminRow).map((m) => [
    when(m.joinedAt), m.name, m.email, Number.isNaN(m.age) ? '' : m.age, m.dob, m.username || '', levels.get(m.level) || '',
    m.profileDone ? 'Yes' : 'No', online.has(m.id) ? 'Online now' : when(m.lastSeenAt), m.posts, m.comments, m.messages, m.friends
  ]);
  const csv = '﻿' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  const date = new Date().toISOString().slice(0, 10);
  res.set('Content-Disposition', `attachment; filename="100m-minds-members-${date}.csv"`);
  res.type('text/csv').send(csv);
});

// Push notifications: the browser asks for the key, then registers this device.
app.get('/api/push/key', requireAdmin, (req, res) => res.json({ publicKey: vapid.publicKey }));
app.post('/api/push/subscribe', requireAdmin, (req, res) => {
  const sub = req.body?.subscription;
  const endpoint = String(sub?.endpoint ?? '');
  const p256dh = String(sub?.keys?.p256dh ?? '');
  const auth = String(sub?.keys?.auth ?? '');
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) {
    return res.status(400).json({ error: 'That device can’t receive notifications.' });
  }
  q.savePushSub.run(endpoint, req.user.id, p256dh, auth, Date.now());
  res.json({ ok: true });
});
app.post('/api/push/unsubscribe', requireAdmin, (req, res) => {
  const endpoint = String(req.body?.endpoint ?? '');
  const row = q.pushSubsFor.all(req.user.id).find((s) => s.endpoint === endpoint);
  if (row) q.deletePushSub.run(endpoint);
  res.json({ ok: true });
});
app.post('/api/push/test', requireAdmin, async (req, res) => {
  const subs = q.pushSubsFor.all(req.user.id);
  if (!subs.length) return res.status(400).json({ error: 'Turn on notifications first.' });
  const body = JSON.stringify({ title: 'Signup alerts are on ✅', body: 'You’ll get one of these each time someone joins $100M Minds.', url: '/admin', tag: 'test' });
  const results = await Promise.allSettled(subs.map((s) => webpush.sendNotification(
    { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 600 })));
  results.forEach((r, i) => {
    if (r.status === 'rejected' && [404, 410].includes(r.reason?.statusCode)) q.deletePushSub.run(subs[i].endpoint);
  });
  const sent = results.filter((r) => r.status === 'fulfilled').length;
  if (!sent) return res.status(502).json({ error: 'The notification service didn’t accept it. Turn notifications off and on again.' });
  res.json({ ok: true, sent });
});

app.get('/api/search', requireMember, (req, res) => {
  const room = String(req.query.room ?? '');
  const text = String(req.query.q ?? '').trim().slice(0, 100);
  if (!canAccessRoom(room, req.user.id) || text.length < 2) return res.json({ messages: [] });
  const like = `%${text.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
  res.json({ messages: q.searchMessages.all(room, like).map(shapeMessage) });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our side.' });
});

// ---------- realtime chat ----------
const online = new Map(); // userId -> open socket count
const EMOJI_RE = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️)+$/u;

io.use((socket, next) => {
  const user = userFromCookieHeader(socket.handshake.headers.cookie);
  if (!user || !user.username) return next(new Error('unauthorized'));
  socket.data.userId = user.id;
  next();
});

// Send an event to everyone who can see a room: room members, or the two people in a DM.
function emitToRoom(room, event, payload) {
  const people = dmParticipants(room);
  if (people) io.to(`user:${people[0]}`).to(`user:${people[1]}`).emit(event, payload);
  else io.to(room).emit(event, payload);
}

// Post and comment text: tidy line breaks, no runs of blank lines.
const cleanText = (s) => String(s ?? '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// Check a post's or comment's attachments: your own fresh uploads, at most a few,
// and videos no longer than a minute. Uploads are only marked used once the post is saved.
function takeAttachments(uid, uploadIds) {
  const F = config.forum;
  const ids = Array.isArray(uploadIds) ? uploadIds.map(String) : [];
  if (ids.length > F.maxAttachments) return { error: `Up to ${F.maxAttachments} photos or videos at a time.` };
  const attachments = [];
  for (const id of ids) {
    const up = q.uploadForUser.get(id, uid);
    if (!up) return { error: 'One of your attachments expired. Attach it again.' };
    if (up.kind === 'video' && up.duration && up.duration > F.maxVideoSeconds + 0.5) {
      return { error: `Videos can be up to ${F.maxVideoSeconds} seconds. “${up.name}” is ${Math.round(up.duration)} seconds.` };
    }
    attachments.push({ url: up.url, kind: up.kind, name: up.name, size: up.size, duration: up.duration ?? null });
  }
  return { attachments, commit: () => { for (const id of ids) q.markUploadUsed.run(id); } };
}

// A member's DM list: one entry per conversation, newest first, with unread counts.
function dmList(uid) {
  return q.dmLastMessages.all(uid, uid).map((row) => {
    const people = dmParticipants(row.room);
    if (!people) return null;
    return {
      room: row.room,
      with: people[0] === uid ? people[1] : people[0],
      last: shapeMessage(row),
      unread: q.dmUnread.get(row.room, uid, row.room, uid).n
    };
  }).filter(Boolean);
}

io.on('connection', (socket) => {
  const uid = socket.data.userId;
  online.set(uid, (online.get(uid) || 0) + 1);
  if (online.get(uid) === 1) io.emit('presence', { userId: uid, online: true });
  for (const room of config.rooms) socket.join(room.id);
  socket.join(`user:${uid}`);

  // First time in the app → "Welcome"; after that → "Welcome back".
  const user = q.userById.get(uid);
  q.touchLastSeen.run(Date.now(), uid);
  if (isAdmin(user)) socket.join('admins');
  io.to('admins').emit('admin:presence', { userId: uid, online: true });
  const isNew = !user.welcomed_at;
  if (isNew) q.markWelcomed.run(Date.now(), uid);

  socket.emit('init', {
    me: { ...me(user), isNew, isAdmin: isAdmin(user) },
    config: clientConfig,
    members: q.members.all().map(publicUser),
    online: [...online.keys()],
    dms: dmList(uid),
    blocked: q.myBlocks.all(uid).map((r) => r.blocked_id),
    friends: friendState(uid)
  });

  const reply = (ack, payload) => typeof ack === 'function' && ack(payload);

  socket.on('history', (data, ack) => {
    const room = String(data?.room ?? '');
    if (!canAccessRoom(room, uid)) return reply(ack, { error: 'Unknown room.' });
    const PAGE = 50;
    const before = Number(data?.before);
    const rows = Number.isInteger(before) && before > 0
      ? q.messagesBefore.all(room, before, PAGE)
      : q.latestMessages.all(room, PAGE);
    reply(ack, { messages: rows.map(shapeMessage), hasMore: rows.length === PAGE });
  });

  socket.on('message:send', (data, ack) => {
    const room = String(data?.room ?? '');
    if (!canAccessRoom(room, uid)) return reply(ack, { error: 'Unknown room.' });
    const people = dmParticipants(room);
    if (people) {
      const other = people[0] === uid ? people[1] : people[0];
      const them = q.userById.get(other);
      if (!them || !them.username) return reply(ack, { error: 'That member isn’t here anymore.' });
      if (q.isBlocked.get(uid, other, other, uid)) return reply(ack, { error: 'You can’t message this person.' });
    }
    if (!messageLimit(uid)) return reply(ack, { error: 'You’re sending messages too fast. Take a breath.' });

    const text = String(data?.text ?? '').replace(/\r\n/g, '\n').replace(/^\s*\n|\s+$/g, '');
    if (text.length > config.maxMessageLength) return reply(ack, { error: `Messages can be up to ${config.maxMessageLength} characters.` });

    const ids = Array.isArray(data?.uploadIds) ? data.uploadIds.slice(0, config.maxAttachmentsPerMessage) : [];
    const attachments = [];
    for (const id of ids) {
      const up = q.uploadForUser.get(String(id), uid);
      if (!up) return reply(ack, { error: 'One of your attachments expired. Attach it again.' });
      attachments.push({ url: up.url, kind: up.kind, name: up.name, size: up.size });
    }
    if (!text && !attachments.length) return reply(ack, { error: 'Type a message or attach something.' });

    for (const id of ids) q.markUploadUsed.run(String(id));
    const info = q.insertMessage.run(room, uid, 'user', text, JSON.stringify(attachments), Date.now());
    const message = shapeMessage(q.messageById.get(info.lastInsertRowid));
    if (people) q.markRead.run(room, uid, message.id); // your own message counts as read
    emitToRoom(room, 'message:new', message);
    reply(ack, { ok: true, message });
  });

  socket.on('message:delete', (data, ack) => {
    const msg = q.messageById.get(Number(data?.id));
    if (!msg || msg.user_id !== uid || msg.type !== 'user') return reply(ack, { error: 'You can only delete your own messages.' });
    q.deleteMessage.run(msg.id);
    emitToRoom(msg.room, 'message:deleted', { id: msg.id, room: msg.room });
    reply(ack, { ok: true });
  });

  socket.on('reaction:toggle', (data, ack) => {
    const msg = q.messageById.get(Number(data?.messageId));
    const emoji = String(data?.emoji ?? '');
    if (!msg || !canAccessRoom(msg.room, uid)) return reply(ack, { error: 'That message is gone.' });
    if (emoji.length > 16 || !EMOJI_RE.test(emoji) || !/\p{Extended_Pictographic}/u.test(emoji)) {
      return reply(ack, { error: 'That isn’t an emoji.' });
    }
    if (q.hasReaction.get(msg.id, uid, emoji)) q.removeReaction.run(msg.id, uid, emoji);
    else {
      const distinct = Object.keys(shapeMessage(msg).reactions);
      if (!distinct.includes(emoji) && distinct.length >= 20) return reply(ack, { error: 'That message has enough reactions.' });
      q.addReaction.run(msg.id, uid, emoji, Date.now());
    }
    emitToRoom(msg.room, 'reaction:update', { messageId: msg.id, room: msg.room, reactions: shapeMessage(msg).reactions });
    reply(ack, { ok: true });
  });

  socket.on('typing', (data) => {
    const room = String(data?.room ?? '');
    if (ROOM_IDS.has(room)) return socket.to(room).emit('typing', { room, userId: uid });
    const people = dmParticipants(room);
    if (people && people.includes(uid)) {
      const other = people[0] === uid ? people[1] : people[0];
      socket.to(`user:${other}`).emit('typing', { room, userId: uid });
    }
  });

  // ---- private messages ----
  socket.on('dm:read', (data) => {
    const room = String(data?.room ?? '');
    const lastId = Number(data?.lastId);
    if (dmParticipants(room) && canAccessRoom(room, uid) && Number.isInteger(lastId) && lastId > 0) {
      q.markRead.run(room, uid, lastId);
    }
  });

  // ---- requests for the community (Home popup) ----
  socket.on('request:add', (data, ack) => {
    const text = String(data?.text ?? '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length < 5) return reply(ack, { error: 'Tell us a bit more about your idea.' });
    if (text.length > 500) return reply(ack, { error: 'Keep it under 500 characters.' });
    if (!requestLimit(uid)) return reply(ack, { error: 'Thanks for all the ideas! Try again in a little while.' });
    const info = q.insertRequest.run(uid, text, Date.now());
    q.addVote.run(info.lastInsertRowid, uid, Date.now()); // your own idea starts with your vote
    const idea = shapeIdea(q.ideaById.get(uid, info.lastInsertRowid));
    io.emit('idea:new', { ...idea, voted: false });
    reply(ack, { ok: true, idea });
  });

  socket.on('ideas:list', (data, ack) => {
    const rows = data?.sort === 'new' ? q.ideasNew.all(uid) : q.ideasTop.all(uid);
    reply(ack, { ideas: rows.map(shapeIdea) });
  });

  socket.on('idea:vote', (data, ack) => {
    const id = Number(data?.id);
    if (!q.ideaById.get(uid, id)) return reply(ack, { error: 'That idea is gone.' });
    if (!voteLimit(uid)) return reply(ack, { error: 'Easy there. Try again in a moment.' });
    const voted = !q.hasVote.get(id, uid);
    if (voted) q.addVote.run(id, uid, Date.now());
    else q.removeVote.run(id, uid);
    io.emit('idea:votes', { id, votes: q.voteCount.get(id).n, userId: uid, voted });
    reply(ack, { ok: true });
  });

  socket.on('idea:delete', (data, ack) => {
    const id = Number(data?.id);
    const row = q.ideaById.get(uid, id);
    if (!row || row.user_id !== uid) return reply(ack, { error: 'You can only delete your own ideas.' });
    q.deleteIdea.run(id);
    io.emit('idea:deleted', { id });
    reply(ack, { ok: true });
  });

  // ---- quotes ----
  socket.on('quotes:list', (data, ack) => {
    const rows = data?.sort === 'top' ? q.quotesTop.all(uid) : q.quotesNewest.all(uid);
    reply(ack, { quotes: rows.map(shapeQuote) });
  });

  socket.on('quote:add', (data, ack) => {
    const text = String(data?.text ?? '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    const author = String(data?.author ?? '').replace(/\s+/g, ' ').trim().replace(/^[-—–\s]+/, '');
    if (text.length < 3) return reply(ack, { error: 'Write a quote first.' });
    if (text.length > 280) return reply(ack, { error: 'Quotes can be up to 280 characters.' });
    if (author.length > 60) return reply(ack, { error: 'Keep the name under 60 characters.' });
    if (!quoteLimit(uid)) return reply(ack, { error: 'That’s a lot of wisdom. Try again in a few minutes.' });
    const info = q.insertQuote.run(uid, text, author, Date.now());
    const quote = shapeQuote(q.quoteById.get(uid, info.lastInsertRowid));
    io.emit('quote:new', { ...quote, liked: false });
    reply(ack, { ok: true, quote });
  });

  socket.on('quote:like', (data, ack) => {
    const id = Number(data?.id);
    if (!q.quoteById.get(uid, id)) return reply(ack, { error: 'That quote is gone.' });
    const liked = !q.hasQuoteLike.get(id, uid);
    if (liked) q.addQuoteLike.run(id, uid, Date.now());
    else q.removeQuoteLike.run(id, uid);
    io.emit('quote:likes', { id, likes: q.quoteLikeCount.get(id).n, userId: uid, liked });
    reply(ack, { ok: true });
  });

  socket.on('quote:delete', (data, ack) => {
    const id = Number(data?.id);
    const row = q.quoteById.get(uid, id);
    if (!row || row.user_id !== uid) return reply(ack, { error: 'You can only delete your own quotes.' });
    q.deleteQuote.run(id);
    io.emit('quote:deleted', { id });
    reply(ack, { ok: true });
  });

  // ---- forum: posts, upvotes, threaded comments, comment likes ----
  socket.on('forum:list', (data, ack) => {
    const LIMIT = 100;
    let rows;
    if (data?.sort === 'new') rows = q.postsNew.all(uid, LIMIT);
    else if (data?.sort === 'top') rows = q.postsTop.all(uid, LIMIT);
    else {
      // Hot: votes and comments, cooling off with age
      const now = Date.now();
      const hot = (p) => (p.votes + p.comments * 0.5 + 1) / Math.pow((now - p.created_at) / 36e5 + 2, 1.5);
      rows = q.postsNew.all(uid, 300).sort((a, b) => hot(b) - hot(a)).slice(0, LIMIT);
    }
    reply(ack, { posts: rows.map(shapePost) });
  });

  socket.on('forum:get', (data, ack) => {
    const row = q.postById.get(uid, Number(data?.id));
    if (!row) return reply(ack, { error: 'That post was deleted.' });
    reply(ack, { post: shapePost(row), comments: q.commentsForPost.all(uid, row.id).map(shapeComment) });
  });

  socket.on('forum:post', (data, ack) => {
    const F = config.forum;
    const title = String(data?.title ?? '').replace(/\s+/g, ' ').trim();
    const body = cleanText(data?.body);
    if (title.length < 3) return reply(ack, { error: 'Give your post a title.' });
    if (title.length > F.maxTitle) return reply(ack, { error: `Titles can be up to ${F.maxTitle} characters.` });
    if (body.length > F.maxBody) return reply(ack, { error: `Posts can be up to ${F.maxBody} characters.` });
    const att = takeAttachments(uid, data?.uploadIds);
    if (att.error) return reply(ack, { error: att.error });
    if (!postLimit(uid)) return reply(ack, { error: 'You’ve posted a lot just now. Try again in a few minutes.' });
    att.commit();
    const info = q.insertPost.run(uid, title, body, JSON.stringify(att.attachments), Date.now());
    q.addPostVote.run(info.lastInsertRowid, uid, Date.now()); // your post starts with your upvote
    const post = shapePost(q.postById.get(uid, info.lastInsertRowid));
    io.emit('forum:post:new', { ...post, voted: false });
    reply(ack, { ok: true, post });
  });

  socket.on('forum:vote', (data, ack) => {
    const id = Number(data?.id);
    if (!q.postById.get(uid, id)) return reply(ack, { error: 'That post was deleted.' });
    if (!voteLimit(uid)) return reply(ack, { error: 'Easy there. Try again in a moment.' });
    const voted = !q.hasPostVote.get(id, uid);
    if (voted) q.addPostVote.run(id, uid, Date.now());
    else q.removePostVote.run(id, uid);
    io.emit('forum:post:votes', { id, votes: q.postVoteCount.get(id).n, userId: uid, voted });
    reply(ack, { ok: true });
  });

  socket.on('forum:delete', (data, ack) => {
    const row = q.postById.get(uid, Number(data?.id));
    if (!row || row.user_id !== uid) return reply(ack, { error: 'You can only delete your own posts.' });
    q.deletePost.run(row.id);
    io.emit('forum:post:deleted', { id: row.id });
    reply(ack, { ok: true });
  });

  socket.on('forum:comment', (data, ack) => {
    const F = config.forum;
    const post = q.postById.get(uid, Number(data?.postId));
    if (!post) return reply(ack, { error: 'That post was deleted.' });
    let parentId = null;
    if (data?.parentId != null) {
      const parent = q.commentById.get(uid, Number(data.parentId));
      if (!parent || parent.post_id !== post.id) return reply(ack, { error: 'That comment is gone.' });
      if (parent.deleted) return reply(ack, { error: 'You can’t reply to a deleted comment.' });
      parentId = parent.id;
    }
    const body = cleanText(data?.body);
    if (body.length > F.maxComment) return reply(ack, { error: `Comments can be up to ${F.maxComment} characters.` });
    const att = takeAttachments(uid, data?.uploadIds);
    if (att.error) return reply(ack, { error: att.error });
    if (!body && !att.attachments.length) return reply(ack, { error: 'Write something or attach a photo or video.' });
    if (!commentLimit(uid)) return reply(ack, { error: 'You’re commenting fast. Take a breath.' });
    att.commit();
    const info = q.insertComment.run(post.id, parentId, uid, body, JSON.stringify(att.attachments), Date.now());
    const comment = shapeComment(q.commentById.get(uid, info.lastInsertRowid));
    io.emit('forum:comment:new', { ...comment, liked: false });
    io.emit('forum:post:comments', { id: post.id, comments: q.postCommentCount.get(post.id).n });
    reply(ack, { ok: true, comment });
  });

  socket.on('forum:comment:like', (data, ack) => {
    const row = q.commentById.get(uid, Number(data?.id));
    if (!row || row.deleted) return reply(ack, { error: 'That comment is gone.' });
    if (!voteLimit(uid)) return reply(ack, { error: 'Easy there. Try again in a moment.' });
    const liked = !q.hasCommentLike.get(row.id, uid);
    if (liked) q.addCommentLike.run(row.id, uid, Date.now());
    else q.removeCommentLike.run(row.id, uid);
    io.emit('forum:comment:likes', { id: row.id, postId: row.post_id, likes: q.commentLikeCount.get(row.id).n, userId: uid, liked });
    reply(ack, { ok: true });
  });

  socket.on('forum:comment:delete', (data, ack) => {
    const row = q.commentById.get(uid, Number(data?.id));
    if (!row || row.deleted || row.user_id !== uid) return reply(ack, { error: 'You can only delete your own comments.' });
    q.softDeleteComment.run(row.id);
    io.emit('forum:comment:deleted', { id: row.id, postId: row.post_id });
    io.emit('forum:post:comments', { id: row.post_id, comments: q.postCommentCount.get(row.post_id).n });
    reply(ack, { ok: true });
  });

  // ---- friends ----
  const pushFriends = (...ids) => { for (const id of ids) io.to(`user:${id}`).emit('friends', friendState(id)); };
  const friendTarget = (data) => {
    const other = String(data?.userId ?? '');
    const them = other && other !== uid ? q.userById.get(other) : null;
    return them && them.username ? other : null;
  };

  socket.on('friend:request', (data, ack) => {
    const other = friendTarget(data);
    if (!other) return reply(ack, { error: 'Unknown member.' });
    if (q.isBlocked.get(uid, other, other, uid)) return reply(ack, { error: 'You can’t add this member.' });
    const row = q.friendRow.get(uid, other, other, uid);
    if (row?.status === 'accepted') return reply(ack, { ok: true });
    if (row && row.requester_id === other) {
      // They already asked you: sending one back means yes.
      q.acceptFriend.run(Date.now(), other, uid);
      io.to(`user:${other}`).emit('friend:notify', { type: 'accepted', userId: uid });
    } else if (!row) {
      if (!friendLimit(uid)) return reply(ack, { error: 'That’s a lot of requests. Try again later.' });
      q.insertFriendRequest.run(uid, other, Date.now());
      io.to(`user:${other}`).emit('friend:notify', { type: 'request', userId: uid });
    }
    pushFriends(uid, other);
    reply(ack, { ok: true });
  });

  socket.on('friend:accept', (data, ack) => {
    const other = friendTarget(data);
    if (!other) return reply(ack, { error: 'Unknown member.' });
    const result = q.acceptFriend.run(Date.now(), other, uid);
    if (!result.changes) return reply(ack, { error: 'That request isn’t there anymore.' });
    io.to(`user:${other}`).emit('friend:notify', { type: 'accepted', userId: uid });
    pushFriends(uid, other);
    reply(ack, { ok: true });
  });

  // Decline a request, cancel your own, or unfriend: all remove the pair's row.
  socket.on('friend:remove', (data, ack) => {
    const other = friendTarget(data);
    if (!other) return reply(ack, { error: 'Unknown member.' });
    q.deleteFriendship.run(uid, other, other, uid);
    pushFriends(uid, other);
    reply(ack, { ok: true });
  });

  socket.on('block', (data, ack) => {
    const other = String(data?.userId ?? '');
    if (!other || other === uid || !q.userById.get(other)) return reply(ack, { error: 'Unknown member.' });
    if (data?.block) {
      q.addBlock.run(uid, other, Date.now());
      q.deleteFriendship.run(uid, other, other, uid); // blocking also ends a friendship or request
      pushFriends(uid, other);
    } else q.removeBlock.run(uid, other);
    const blocked = q.myBlocks.all(uid).map((r) => r.blocked_id);
    io.to(`user:${uid}`).emit('blocks', { blocked });
    reply(ack, { ok: true, blocked });
  });

  socket.on('disconnect', () => {
    q.touchLastSeen.run(Date.now(), uid);
    const left = (online.get(uid) || 1) - 1;
    if (left > 0) online.set(uid, left);
    else {
      online.delete(uid);
      io.emit('presence', { userId: uid, online: false });
      io.to('admins').emit('admin:presence', { userId: uid, online: false, lastSeenAt: Date.now() });
    }
  });
});

// Clear out expired logins and reset links now, then every few hours.
const purgeExpired = () => { q.purgeSessions.run(Date.now()); q.purgeResets.run(Date.now()); };
purgeExpired();
setInterval(purgeExpired, 6 * 3600_000).unref();
adminAccountIds(); // remember which account each name in ADMINS belongs to, before anyone renames
server.listen(config.port, () => {
  console.log(`\n  ${config.appName} is running`);
  console.log(`  Local:   http://localhost:${config.port}`);
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const n of nets || []) {
      if (n.family === 'IPv4' && !n.internal) console.log(`  Network: http://${n.address}:${config.port}`);
    }
  }
  console.log('');
});
