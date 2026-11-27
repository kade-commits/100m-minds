# $100M Minds

A chat community for young entrepreneurs aged 16–25.

## Run it

```
npm install
npm start
```

Then open http://localhost:3000. Use `npm run dev` to restart automatically when you edit server files.
Needs Node 24 (it uses Node's built-in SQLite). To put it online, see [DEPLOY.md](DEPLOY.md).

To try it with two people on one computer, sign up once at `http://localhost:3000`, then sign up again at `http://127.0.0.1:3000` or in a private window. Each address keeps its own login.

## The three pages

| Page | Path | What it does |
|---|---|---|
| Landing | `/` | Animated dot-wave background, sign up (name, email, password, date of birth) or log in |
| Profile setup | `/setup` | Pick a username (checked live), upload a photo (cropped to a square) or pick a default avatar, and pick an entrepreneur level (Just starting out → Scaling). The same page edits your profile later |
| Chat | `/chat` | Rooms on the left; search, members, invite and your profile picture in the top bar; members on the right |

The chat has photo and video attachments (button, drag and drop, or paste), links, YouTube previews, an emoji picker, emoji reactions, @mentions, **bold** / *italic* / `code`, typing indicators, online status, join messages with a Wave button, deleting your own messages, and message search (Ctrl K).

## Changing things

- **Name, age range, entrepreneur levels, rooms, limits:** `config.js`. Add a room to the `rooms` list and it shows in the sidebar.
- **Colours and fonts:** the variables at the top of `public/css/base.css`.
- **Default avatars:** edit `scripts/make-avatars.js`, then run `node scripts/make-avatars.js`.

## Files

```
server.js          Express server, sign-up/log-in, uploads, live chat (Socket.IO)
lib/db.js          SQLite tables and queries (data/community.db)
config.js          Name, ages, rooms, limits
views/             The three pages (index, setup, chat)
public/css, js     Styles and browser code
public/avatars     Default profile pictures
uploads/           Photos and videos people upload (created on first run)
```

## Privacy and safety built in

- Other members only see username, photo and entrepreneur level. Real names, emails and birthdays stay private.
- Passwords are hashed (scrypt). Logins use secure, HTTP-only cookies.
- Uploaded files are only visible to logged-in members, and only images and videos are accepted.
- The age check runs on the server too, not just in the form.
