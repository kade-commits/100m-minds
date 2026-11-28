// One place to change the community's name, age range and rooms.
const path = require('node:path');

// Where the database and members' uploads are kept.
// Locally: ./data and ./uploads. Online, set DATA_DIR to the host's storage disk (e.g. /data)
// and both go inside it, so they survive restarts and redeploys.
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : null;

module.exports = {
  appName: '$100M Minds',
  tagline: 'The exclusive community for young entrepreneurs',
  ageMin: 16,
  ageMax: 25,

  // Rooms show in the left sidebar. Add more here later, e.g.
  // { id: 'wins', name: 'wins', topic: 'Post your first sale, first client, first anything' }
  rooms: [
    { id: 'general', name: 'general', topic: 'Introduce yourself, share what you are building, ask anything' }
  ],

  // Entrepreneur levels members pick on their profile, lowest to highest.
  // The id is what gets saved, so change labels freely but keep ids stable once people have picked them.
  levels: [
    { id: 'starting', icon: '🌱', label: 'Just starting out', hint: 'Exploring ideas, no sales yet' },
    { id: 'first-sales', icon: '💸', label: 'First sales', hint: 'Made my first money' },
    { id: 'growing', icon: '📈', label: 'Growing', hint: 'Making money every month' },
    { id: 'full-time', icon: '🏆', label: 'Full-time', hint: 'It’s my main income' },
    { id: 'scaling', icon: '🚀', label: 'Scaling', hint: 'Hiring, systems, bigger numbers' },
    { id: 'silent', icon: '🥷', label: 'Working in silence', hint: 'Building quietly, letting results talk later' }
  ],

  // Usernames that can read members' requests at /requests (e.g. ['yourusername']).
  // Online you can also set ADMINS=name1,name2 on the host instead of editing this file.
  admins: [
    ...(process.env.ADMINS || '').split(',').map((name) => name.trim().replace(/^@/, '')).filter(Boolean)
  ],

  // The landing page counts members against this: "First 100 members go free · 2 / 100".
  freeSpots: 100,

  port: Number(process.env.PORT) || 3000,
  // The public address, used as the contact for push notifications.
  siteUrl: process.env.SITE_URL || 'https://www.100mminds.com',
  dataDir: DATA_DIR || path.join(__dirname, 'data'),
  uploadsDir: DATA_DIR ? path.join(DATA_DIR, 'uploads') : path.join(__dirname, 'uploads'),

  // Limits
  maxMessageLength: 2000,
  maxAttachmentsPerMessage: 10,
  maxUploadBytes: 25 * 1024 * 1024,  // 25 MB per photo
  maxVideoBytes: 100 * 1024 * 1024,  // 100 MB per video (a minute of phone video fits)
  maxAvatarBytes: 5 * 1024 * 1024,

  // Forum
  forum: {
    maxTitle: 200,
    maxBody: 5000,
    maxComment: 2000,
    maxAttachments: 4,     // per post or comment
    maxVideoSeconds: 60
  }
};
