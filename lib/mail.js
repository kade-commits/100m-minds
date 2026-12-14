// Sends email through Resend (resend.com) once RESEND_API_KEY is set on the host.
// Until then mailEnabled is false and sendMail does nothing, so callers fall back to something else
// (a password reset request goes to the admins, who send the member a link themselves).
const config = require('../config');

const KEY = process.env.RESEND_API_KEY || '';
const DOMAIN = new URL(config.siteUrl).hostname.replace(/^www\./, '');
// Must be an address at a domain verified in Resend, e.g. "$100M Minds <no-reply@100mminds.com>".
const FROM = process.env.MAIL_FROM || `${config.appName} <no-reply@${DOMAIN}>`;

const mailEnabled = Boolean(KEY);

async function sendMail({ to, subject, text, html }) {
  if (!KEY) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(15_000)
    });
    if (res.ok) return true;
    console.error('email failed:', res.status, (await res.text().catch(() => '')).slice(0, 300));
  } catch (err) {
    console.error('email failed:', err.message);
  }
  return false;
}

module.exports = { sendMail, mailEnabled };
