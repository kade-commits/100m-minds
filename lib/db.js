// SQLite storage using Node's built-in driver (Node 22.13+). The file lives in config.dataDir.
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');

const dataDir = config.dataDir;
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, 'community.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    salt          TEXT NOT NULL,
    dob           TEXT NOT NULL,
    username      TEXT UNIQUE COLLATE NOCASE,
    avatar        TEXT,
    level         TEXT,                     -- one of config.levels ids
    created_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS uploads (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    url        TEXT NOT NULL,
    kind       TEXT NOT NULL,          -- image | video
    name       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    used       INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    room        TEXT NOT NULL,
    user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
    type        TEXT NOT NULL DEFAULT 'user',   -- user | join
    text        TEXT NOT NULL DEFAULT '',
    attachments TEXT NOT NULL DEFAULT '[]',
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_room_id ON messages(room, id);

  CREATE TABLE IF NOT EXISTS reactions (
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  );
`);

// Databases made before levels existed get the new column added.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'level')) {
  db.exec('ALTER TABLE users ADD COLUMN level TEXT');
}

// Welcome screen: has this member seen their first "Welcome" yet?
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'welcomed_at')) {
  db.exec('ALTER TABLE users ADD COLUMN welcomed_at INTEGER');
}

// Private messages live in the messages table with room = 'dm:<userId>:<userId>' (ids sorted).
db.exec(`
  CREATE TABLE IF NOT EXISTS dm_reads (
    room         TEXT NOT NULL,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room, user_id)
  );
  CREATE TABLE IF NOT EXISTS blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
  );

  -- Motivational quotes members share, and who loved which
  CREATE TABLE IF NOT EXISTS quotes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text       TEXT NOT NULL,
    author     TEXT NOT NULL DEFAULT '',   -- empty = the member's own words
    created_at INTEGER NOT NULL
  );
  -- Ideas members send in from the Home popup
  CREATE TABLE IF NOT EXISTS feature_requests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
    text       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS request_votes (
    request_id INTEGER NOT NULL REFERENCES feature_requests(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (request_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS quote_likes (
    quote_id   INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (quote_id, user_id)
  );
`);

// When each member was last in the app (for the admin dashboard).
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'last_seen_at')) {
  db.exec('ALTER TABLE users ADD COLUMN last_seen_at INTEGER');
}

// Devices that asked for push notifications (admins: "someone just signed up").
db.exec(`
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint   TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`);

// Admin status follows the account, not the name: the account first seen with a name from ADMINS
// is remembered here, so renaming keeps admin and nobody else can take that name to become admin.
db.exec(`
  CREATE TABLE IF NOT EXISTS admin_bindings (
    name     TEXT PRIMARY KEY,               -- the name as listed in ADMINS, lowercase
    user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bound_at INTEGER NOT NULL
  );
`);

// Password resets: one-time links that let someone set a new password. Only a hash of each link's
// secret is kept, so a copy of the database can't be used to take over accounts.
db.exec(`
  CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    made_by    TEXT NOT NULL                 -- email (the member asked) | admin (made on the dashboard)
  );
  CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);
`);
// When a member asked for a reset that no email could deliver, so the dashboard can show it to admins.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'reset_requested_at')) {
  db.exec('ALTER TABLE users ADD COLUMN reset_requested_at INTEGER');
}

// Video length in seconds (filled in on upload), so the forum can keep clips to a minute.
if (!db.prepare('PRAGMA table_info(uploads)').all().some((c) => c.name === 'duration')) {
  db.exec('ALTER TABLE uploads ADD COLUMN duration REAL');
}

// Forum (posts, upvotes, threaded comments, comment likes) and friends.
db.exec(`
  CREATE TABLE IF NOT EXISTS forum_posts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL DEFAULT '',
    attachments TEXT NOT NULL DEFAULT '[]',
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS forum_post_votes (
    post_id    INTEGER NOT NULL REFERENCES forum_posts(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (post_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS forum_comments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id     INTEGER NOT NULL REFERENCES forum_posts(id) ON DELETE CASCADE,
    parent_id   INTEGER REFERENCES forum_comments(id) ON DELETE CASCADE,
    user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
    body        TEXT NOT NULL DEFAULT '',
    attachments TEXT NOT NULL DEFAULT '[]',
    deleted     INTEGER NOT NULL DEFAULT 0,   -- deleted comments stay as a placeholder so replies keep their place
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS forum_comments_post ON forum_comments(post_id, id);
  CREATE TABLE IF NOT EXISTS forum_comment_likes (
    comment_id INTEGER NOT NULL REFERENCES forum_comments(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (comment_id, user_id)
  );
  -- One row per pair: pending until the other person accepts
  CREATE TABLE IF NOT EXISTS friendships (
    requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status       TEXT NOT NULL DEFAULT 'pending',   -- pending | accepted
    created_at   INTEGER NOT NULL,
    accepted_at  INTEGER,
    PRIMARY KEY (requester_id, addressee_id)
  );
  CREATE INDEX IF NOT EXISTS friendships_addressee ON friendships(addressee_id);
`);

const POST_COLUMNS = `p.id, p.user_id, p.title, p.body, p.attachments, p.created_at,
  (SELECT COUNT(*) FROM forum_post_votes v WHERE v.post_id = p.id) AS votes,
  EXISTS (SELECT 1 FROM forum_post_votes v WHERE v.post_id = p.id AND v.user_id = ?) AS voted,
  (SELECT COUNT(*) FROM forum_comments c WHERE c.post_id = p.id AND c.deleted = 0) AS comments`;

const COMMENT_COLUMNS = `c.id, c.post_id, c.parent_id, c.user_id, c.body, c.attachments, c.deleted, c.created_at,
  (SELECT COUNT(*) FROM forum_comment_likes l WHERE l.comment_id = c.id) AS likes,
  EXISTS (SELECT 1 FROM forum_comment_likes l WHERE l.comment_id = c.id AND l.user_id = ?) AS liked`;

// One account as the admin dashboard sees it, with activity counts.
const ADMIN_MEMBER_COLUMNS = `u.id, u.name, u.email, u.dob, u.username, u.avatar, u.level, u.created_at, u.last_seen_at, u.reset_requested_at,
  (SELECT COUNT(*) FROM forum_posts p WHERE p.user_id = u.id) AS posts,
  (SELECT COUNT(*) FROM forum_comments c WHERE c.user_id = u.id AND c.deleted = 0) AS comments,
  (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.type = 'user') AS messages,
  (SELECT COUNT(*) FROM friendships f WHERE f.status = 'accepted' AND (f.requester_id = u.id OR f.addressee_id = u.id)) AS friends`;

const IDEA_COLUMNS = `r.id, r.user_id, r.text, r.created_at,
  (SELECT COUNT(*) FROM request_votes v WHERE v.request_id = r.id) AS votes,
  EXISTS (SELECT 1 FROM request_votes v WHERE v.request_id = r.id AND v.user_id = ?) AS voted`;

const QUOTE_COLUMNS =`q.id, q.user_id, q.text, q.author, q.created_at,
  (SELECT COUNT(*) FROM quote_likes l WHERE l.quote_id = q.id) AS likes,
  EXISTS (SELECT 1 FROM quote_likes l WHERE l.quote_id = q.id AND l.user_id = ?) AS liked`;

const q = {
  markWelcomed: db.prepare('UPDATE users SET welcomed_at = ? WHERE id = ? AND welcomed_at IS NULL'),
  dmLastMessages: db.prepare(`SELECT m.* FROM messages m
    JOIN (SELECT room, MAX(id) AS max_id FROM messages
          WHERE room LIKE ('dm:' || ? || ':%') OR room LIKE ('dm:%:' || ?)
          GROUP BY room) last ON last.max_id = m.id
    ORDER BY m.id DESC`),
  dmUnread: db.prepare(`SELECT COUNT(*) AS n FROM messages
    WHERE room = ? AND (user_id IS NULL OR user_id != ?)
      AND id > COALESCE((SELECT last_read_id FROM dm_reads WHERE room = ? AND user_id = ?), 0)`),
  markRead: db.prepare(`INSERT INTO dm_reads (room, user_id, last_read_id) VALUES (?, ?, ?)
    ON CONFLICT(room, user_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)`),
  isBlocked: db.prepare(`SELECT 1 AS x FROM blocks
    WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`),
  addBlock: db.prepare('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)'),
  removeBlock: db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?'),
  myBlocks: db.prepare('SELECT blocked_id FROM blocks WHERE blocker_id = ?'),

  insertRequest: db.prepare('INSERT INTO feature_requests (user_id, text, created_at) VALUES (?, ?, ?)'),
  allRequests: db.prepare(`SELECT r.id, r.text, r.created_at, u.username, u.level,
                             (SELECT COUNT(*) FROM request_votes v WHERE v.request_id = r.id) AS votes
                           FROM feature_requests r LEFT JOIN users u ON u.id = r.user_id
                           ORDER BY votes DESC, r.id DESC LIMIT 500`),
  ideasTop: db.prepare(`SELECT ${IDEA_COLUMNS} FROM feature_requests r ORDER BY votes DESC, r.id DESC LIMIT 200`),
  ideasNew: db.prepare(`SELECT ${IDEA_COLUMNS} FROM feature_requests r ORDER BY r.id DESC LIMIT 200`),
  ideaById: db.prepare(`SELECT ${IDEA_COLUMNS} FROM feature_requests r WHERE r.id = ?`),
  deleteIdea: db.prepare('DELETE FROM feature_requests WHERE id = ?'),
  hasVote: db.prepare('SELECT 1 AS x FROM request_votes WHERE request_id = ? AND user_id = ?'),
  addVote: db.prepare('INSERT OR IGNORE INTO request_votes (request_id, user_id, created_at) VALUES (?, ?, ?)'),
  removeVote: db.prepare('DELETE FROM request_votes WHERE request_id = ? AND user_id = ?'),
  voteCount: db.prepare('SELECT COUNT(*) AS n FROM request_votes WHERE request_id = ?'),

  quotesNewest: db.prepare(`SELECT ${QUOTE_COLUMNS} FROM quotes q ORDER BY q.id DESC LIMIT 120`),
  quotesTop: db.prepare(`SELECT ${QUOTE_COLUMNS} FROM quotes q ORDER BY likes DESC, q.id DESC LIMIT 120`),
  quoteById: db.prepare(`SELECT ${QUOTE_COLUMNS} FROM quotes q WHERE q.id = ?`),
  insertQuote: db.prepare('INSERT INTO quotes (user_id, text, author, created_at) VALUES (?, ?, ?, ?)'),
  deleteQuote: db.prepare('DELETE FROM quotes WHERE id = ?'),
  hasQuoteLike: db.prepare('SELECT 1 AS x FROM quote_likes WHERE quote_id = ? AND user_id = ?'),
  addQuoteLike: db.prepare('INSERT OR IGNORE INTO quote_likes (quote_id, user_id, created_at) VALUES (?, ?, ?)'),
  removeQuoteLike: db.prepare('DELETE FROM quote_likes WHERE quote_id = ? AND user_id = ?'),
  quoteLikeCount: db.prepare('SELECT COUNT(*) AS n FROM quote_likes WHERE quote_id = ?'),

  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  userByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  userByUsername: db.prepare('SELECT id FROM users WHERE username = ?'),
  insertUser: db.prepare(`INSERT INTO users (id, name, email, password_hash, salt, dob, created_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?)`),
  updateProfile: db.prepare('UPDATE users SET username = ?, avatar = ?, level = ? WHERE id = ?'),
  members: db.prepare(`SELECT id, username, avatar, level, created_at FROM users
                       WHERE username IS NOT NULL ORDER BY username COLLATE NOCASE`),
  memberCount: db.prepare('SELECT COUNT(*) AS n FROM users WHERE username IS NOT NULL'),

  insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  sessionUser: db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                           WHERE s.token_hash = ? AND s.expires_at > ?`),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  deleteOtherSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?'),

  // ---- passwords ----
  setPassword: db.prepare('UPDATE users SET password_hash = ?, salt = ?, reset_requested_at = NULL WHERE id = ?'),
  markResetRequested: db.prepare('UPDATE users SET reset_requested_at = ? WHERE id = ?'),
  insertReset: db.prepare(`INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, made_by)
                           VALUES (?, ?, ?, ?, ?)`),
  resetByToken: db.prepare('SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > ?'),
  deleteUserResets: db.prepare('DELETE FROM password_resets WHERE user_id = ?'),
  purgeResets: db.prepare('DELETE FROM password_resets WHERE expires_at <= ?'),

  insertUpload: db.prepare(`INSERT INTO uploads (id, user_id, url, kind, name, size, duration, created_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),

  // ---- forum ----
  postsNew: db.prepare(`SELECT ${POST_COLUMNS} FROM forum_posts p ORDER BY p.id DESC LIMIT ?`),
  postsTop: db.prepare(`SELECT ${POST_COLUMNS} FROM forum_posts p ORDER BY votes DESC, p.id DESC LIMIT ?`),
  postsByUser: db.prepare(`SELECT ${POST_COLUMNS} FROM forum_posts p WHERE p.user_id = ? ORDER BY p.id DESC LIMIT 100`),
  postById: db.prepare(`SELECT ${POST_COLUMNS} FROM forum_posts p WHERE p.id = ?`),
  insertPost: db.prepare('INSERT INTO forum_posts (user_id, title, body, attachments, created_at) VALUES (?, ?, ?, ?, ?)'),
  deletePost: db.prepare('DELETE FROM forum_posts WHERE id = ?'),
  hasPostVote: db.prepare('SELECT 1 AS x FROM forum_post_votes WHERE post_id = ? AND user_id = ?'),
  addPostVote: db.prepare('INSERT OR IGNORE INTO forum_post_votes (post_id, user_id, created_at) VALUES (?, ?, ?)'),
  removePostVote: db.prepare('DELETE FROM forum_post_votes WHERE post_id = ? AND user_id = ?'),
  postVoteCount: db.prepare('SELECT COUNT(*) AS n FROM forum_post_votes WHERE post_id = ?'),
  postCommentCount: db.prepare('SELECT COUNT(*) AS n FROM forum_comments WHERE post_id = ? AND deleted = 0'),

  commentsForPost: db.prepare(`SELECT ${COMMENT_COLUMNS} FROM forum_comments c WHERE c.post_id = ? ORDER BY c.id ASC`),
  commentById: db.prepare(`SELECT ${COMMENT_COLUMNS} FROM forum_comments c WHERE c.id = ?`),
  insertComment: db.prepare(`INSERT INTO forum_comments (post_id, parent_id, user_id, body, attachments, created_at)
                             VALUES (?, ?, ?, ?, ?, ?)`),
  softDeleteComment: db.prepare("UPDATE forum_comments SET deleted = 1, body = '', attachments = '[]' WHERE id = ?"),
  hasCommentLike: db.prepare('SELECT 1 AS x FROM forum_comment_likes WHERE comment_id = ? AND user_id = ?'),
  addCommentLike: db.prepare('INSERT OR IGNORE INTO forum_comment_likes (comment_id, user_id, created_at) VALUES (?, ?, ?)'),
  removeCommentLike: db.prepare('DELETE FROM forum_comment_likes WHERE comment_id = ? AND user_id = ?'),
  commentLikeCount: db.prepare('SELECT COUNT(*) AS n FROM forum_comment_likes WHERE comment_id = ?'),

  // ---- admin dashboard ----
  adminMembers: db.prepare(`SELECT ${ADMIN_MEMBER_COLUMNS} FROM users u ORDER BY u.created_at DESC`),
  adminMember: db.prepare(`SELECT ${ADMIN_MEMBER_COLUMNS} FROM users u WHERE u.id = ?`),
  touchLastSeen: db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?'),
  accountCount: db.prepare('SELECT COUNT(*) AS n FROM users'),
  adminBinding: db.prepare('SELECT user_id FROM admin_bindings WHERE name = ?'),
  bindAdmin: db.prepare('INSERT OR IGNORE INTO admin_bindings (name, user_id, bound_at) VALUES (?, ?, ?)'),
  savePushSub: db.prepare(`INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`),
  deletePushSub: db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?'),
  pushSubsFor: db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?'),

  // ---- friends ----
  friendRow: db.prepare(`SELECT * FROM friendships
    WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)`),
  friendRowsFor: db.prepare('SELECT * FROM friendships WHERE requester_id = ? OR addressee_id = ?'),
  insertFriendRequest: db.prepare(`INSERT OR IGNORE INTO friendships (requester_id, addressee_id, status, created_at)
                                   VALUES (?, ?, 'pending', ?)`),
  acceptFriend: db.prepare(`UPDATE friendships SET status = 'accepted', accepted_at = ?
                            WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'`),
  deleteFriendship: db.prepare(`DELETE FROM friendships
    WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)`),
  uploadForUser: db.prepare('SELECT * FROM uploads WHERE id = ? AND user_id = ? AND used = 0'),
  markUploadUsed: db.prepare('UPDATE uploads SET used = 1 WHERE id = ?'),

  insertMessage: db.prepare(`INSERT INTO messages (room, user_id, type, text, attachments, created_at)
                             VALUES (?, ?, ?, ?, ?, ?)`),
  messageById: db.prepare('SELECT * FROM messages WHERE id = ?'),
  latestMessages: db.prepare(`SELECT * FROM (SELECT * FROM messages WHERE room = ? ORDER BY id DESC LIMIT ?)
                              ORDER BY id ASC`),
  messagesBefore: db.prepare(`SELECT * FROM (SELECT * FROM messages WHERE room = ? AND id < ? ORDER BY id DESC LIMIT ?)
                              ORDER BY id ASC`),
  searchMessages: db.prepare(`SELECT * FROM messages WHERE room = ? AND type = 'user' AND text LIKE ? ESCAPE '\\'
                              ORDER BY id DESC LIMIT 50`),
  deleteMessage: db.prepare('DELETE FROM messages WHERE id = ?'),

  reactionsFor: db.prepare('SELECT message_id, user_id, emoji FROM reactions WHERE message_id = ? ORDER BY created_at'),
  hasReaction: db.prepare('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?'),
  addReaction: db.prepare('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)'),
  removeReaction: db.prepare('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
};

// Turn a message row into what the browser gets, reactions grouped as { emoji: [userId, ...] }.
function shapeMessage(row) {
  const reactions = {};
  for (const r of q.reactionsFor.all(row.id)) {
    (reactions[r.emoji] ||= []).push(r.user_id);
  }
  return {
    id: row.id,
    room: row.room,
    userId: row.user_id,
    type: row.type,
    text: row.text,
    attachments: JSON.parse(row.attachments),
    createdAt: row.created_at,
    reactions
  };
}

// ---------- admins ----------
// ADMINS lists names. The account using a listed name is remembered (admin_bindings), so:
// renaming keeps admin; the listed name stays reserved for that account; taking the name out
// of ADMINS takes admin away again.
const adminNames = () => (config.admins || []).map((n) => n.trim().toLowerCase()).filter(Boolean);

function adminFor(name) {
  const bound = q.adminBinding.get(name);
  if (bound) return bound.user_id;
  const holder = q.userByUsername.get(name); // username column ignores capitals
  if (!holder) return null;
  q.bindAdmin.run(name, holder.id, Date.now());
  return holder.id;
}
const adminAccountIds = () => [...new Set(adminNames().map(adminFor).filter(Boolean))];
const isAdminUser = (u) => Boolean(u?.id) && adminAccountIds().includes(u.id);
// A name from ADMINS already belongs to another account: nobody else may use it.
function adminNameReserved(username, selfId) {
  const name = String(username || '').toLowerCase();
  if (!adminNames().includes(name)) return false;
  const owner = adminFor(name);
  return Boolean(owner && owner !== selfId);
}

// What other members can see. Real names, emails and birthdays stay private.
// Admins get an "Admin" tag next to their name.
function publicUser(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, avatar: u.avatar, level: u.level || null, joinedAt: u.created_at, isAdmin: isAdminUser(u) };
}

function shapeQuote(row) {
  return {
    id: row.id,
    userId: row.user_id,
    text: row.text,
    author: row.author,
    createdAt: row.created_at,
    likes: row.likes,
    liked: Boolean(row.liked)
  };
}

function shapeIdea(row) {
  return {
    id: row.id,
    userId: row.user_id,
    text: row.text,
    createdAt: row.created_at,
    votes: row.votes,
    voted: Boolean(row.voted)
  };
}

function shapePost(row) {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    body: row.body,
    attachments: JSON.parse(row.attachments),
    createdAt: row.created_at,
    votes: row.votes,
    voted: Boolean(row.voted),
    comments: row.comments
  };
}

function shapeComment(row) {
  const deleted = Boolean(row.deleted);
  return {
    id: row.id,
    postId: row.post_id,
    parentId: row.parent_id,
    userId: deleted ? null : row.user_id,
    body: row.body,
    attachments: JSON.parse(row.attachments),
    deleted,
    createdAt: row.created_at,
    likes: row.likes,
    liked: Boolean(row.liked)
  };
}

// A member's friends, and requests waiting either way.
function friendState(uid) {
  const out = { friends: [], incoming: [], outgoing: [] };
  for (const r of q.friendRowsFor.all(uid, uid)) {
    const other = r.requester_id === uid ? r.addressee_id : r.requester_id;
    if (r.status === 'accepted') out.friends.push(other);
    else if (r.addressee_id === uid) out.incoming.push(other);
    else out.outgoing.push(other);
  }
  return out;
}

module.exports = {
  db, q, shapeMessage, shapeQuote, shapeIdea, shapePost, shapeComment, friendState, publicUser,
  isAdminUser, adminAccountIds, adminNameReserved
};
