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

  insertUpload: db.prepare(`INSERT INTO uploads (id, user_id, url, kind, name, size, created_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?)`),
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

// What other members can see. Real names, emails and birthdays stay private.
function publicUser(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, avatar: u.avatar, level: u.level || null, joinedAt: u.created_at };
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

module.exports = { db, q, shapeMessage, shapeQuote, shapeIdea, publicUser };
