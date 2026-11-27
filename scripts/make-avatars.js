// Generates the default profile pictures in public/avatars. Run: node scripts/make-avatars.js
const fs = require('node:fs');
const path = require('node:path');

const out = path.join(__dirname, '..', 'public', 'avatars');
fs.mkdirSync(out, { recursive: true });

const C = {
  lemon: '#F5E04F', pale: '#FBF3B4', ink: '#151517', cream: '#F2EDE1', coral: '#FF7A59',
  mint: '#6EDDB0', sky: '#7CC4FF', lilac: '#B7A4FF', orange: '#FF9F1C', pink: '#FF8FC7', forest: '#1F4D3A', navy: '#1E2A5A'
};

const shapes = {
  sun: (a, b, c) => `<rect width="100" height="100" fill="${a}"/><circle cx="50" cy="104" r="44" fill="${b}"/><circle cx="71" cy="31" r="12" fill="${c}"/>`,
  split: (a, b, c) => `<rect width="100" height="100" fill="${a}"/><path d="M0 100 100 0v100z" fill="${b}"/><circle cx="50" cy="50" r="19" fill="${c}"/>`,
  rings: (a, b, c) => `<rect width="100" height="100" fill="${a}"/><circle cx="50" cy="50" r="38" fill="${b}"/><circle cx="50" cy="50" r="24" fill="${a}"/><circle cx="50" cy="50" r="10" fill="${c}"/>`,
  quarters: (a, b, c) => `<rect width="100" height="100" fill="${a}"/><path d="M0 0h56A56 56 0 0 1 0 56z" fill="${b}"/><path d="M100 100H44a56 56 0 0 1 56-56z" fill="${c}"/><rect x="62" y="16" width="20" height="20" fill="${b}"/>`,
  face: (a, b, ink) => `<rect width="100" height="100" fill="${a}"/><circle cx="50" cy="58" r="30" fill="${b}"/><circle cx="40" cy="54" r="3.6" fill="${ink}"/><circle cx="60" cy="54" r="3.6" fill="${ink}"/><path d="M40 66q10 8 20 0" fill="none" stroke="${ink}" stroke-width="3.6" stroke-linecap="round"/>`,
  lemon: (a, b, c) => {
    const lines = Array.from({ length: 8 }, (_, i) => {
      const t = (i * Math.PI) / 4;
      return `<line x1="50" y1="50" x2="${(50 + 25 * Math.cos(t)).toFixed(2)}" y2="${(50 + 25 * Math.sin(t)).toFixed(2)}"/>`;
    }).join('');
    return `<rect width="100" height="100" fill="${a}"/><circle cx="50" cy="50" r="31" fill="${b}"/><circle cx="50" cy="50" r="25" fill="${c}"/><g stroke="${b}" stroke-width="2.4" stroke-linecap="round">${lines}</g>`;
  }
};

const avatars = [
  ['lemon', C.ink, C.lemon, C.pale],
  ['face', C.lemon, C.cream, C.ink],
  ['sun', C.navy, C.coral, C.lemon],
  ['split', C.mint, C.forest, C.cream],
  ['rings', C.lilac, C.ink, C.lemon],
  ['quarters', C.cream, C.coral, C.sky],
  ['face', C.sky, C.lemon, C.ink],
  ['sun', C.pink, C.ink, C.cream],
  ['split', C.orange, C.cream, C.ink],
  ['rings', C.forest, C.mint, C.coral],
  ['quarters', C.ink, C.lemon, C.lilac],
  ['face', C.coral, C.pink, C.ink]
];

avatars.forEach(([shape, a, b, c], i) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${shapes[shape](a, b, c)}</svg>\n`;
  fs.writeFileSync(path.join(out, `avatar-${String(i + 1).padStart(2, '0')}.svg`), svg);
});
console.log(`Wrote ${avatars.length} avatars to ${out}`);
