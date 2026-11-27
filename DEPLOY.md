# Putting $100M Minds online (Railway)

The app needs a server that stays on: live chat keeps a connection open, and the database and
members' photos are files on disk. Railway runs it for about $5 a month (Hobby plan).

## 1. Code on GitHub

The code lives in a GitHub repository. Railway pulls it from there and redeploys every time you push.
Your local test accounts and photos (`data/`, `uploads/`) are not uploaded: the live site starts empty.

## 2. Create the app on Railway

1. Sign up at railway.com using your GitHub account, and pick the Hobby plan.
2. **New Project → Deploy from GitHub repo**, then choose this repository.
   The first build takes a minute or two.

## 3. Give it a storage disk (before anyone signs up)

Without this, every redeploy wipes all accounts and messages.

1. In the project, right-click the service (or press Ctrl+K) and choose **Add Volume**.
2. Mount path: `/data`

## 4. Settings

In the service's **Variables** tab, add:

| Name | Value | Why |
| --- | --- | --- |
| `NODE_ENV` | `production` | Secure login cookies and caching |
| `DATA_DIR` | `/data` | Database and photos go on the storage disk |
| `ADMINS` | your username | Lets you read members' requests at `/requests` (add it after you sign up; separate several with commas) |

Railway redeploys after you save the variables.

## 5. Get your link

**Settings → Networking → Generate Domain.** If it asks for a port, keep the one it suggests
(the app listens on whatever port Railway gives it).

Open the link, sign up, set up your profile and send a message. Then try it on your phone.

## 6. Your own domain (optional)

Buy a domain (Cloudflare, Namecheap, Porkbun…), then in Railway go to
**Settings → Networking → Custom Domain**, type it in, and add the record Railway shows you
at the place you bought the domain. HTTPS is set up for you.

## Updating the site

Change the code, commit, and push to GitHub. Railway rebuilds and restarts it in about a minute.
Accounts, messages and photos stay on the storage disk.

## Things to keep in mind

- **Run one copy only.** Don't raise the replica count: the database is a single file and
  who's-online is kept in memory, so two copies would drift apart.
- **Back up the disk.** Railway can snapshot the volume (open the volume → **Backups**).
- **Sign-up limit.** Each visitor gets 12 sign-up or login attempts a minute. Railway passes the
  visitor's address in the `X-Real-IP` header and the app reads it there. On another host, set
  `TRUST_PROXY=1` instead.
