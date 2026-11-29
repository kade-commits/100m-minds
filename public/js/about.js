// About page: the red streak fills as you read, the free-spots counter, and the right buttons
// for visitors (join / log in) and members (enter the club).
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);

  // ---- the streak follows your reading position ----
  const fill = $('#spine-fill');
  const main = $('.about-main');
  const top = $('.about-top');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let ticking = false;
  function update() {
    ticking = false;
    top.classList.toggle('is-stuck', window.scrollY > 8);
    if (still.matches) { fill.style.setProperty('--p', 1); return; }
    const box = main.getBoundingClientRect();
    // Where the middle of the screen is, as a share of the page's text
    const read = (window.innerHeight * 0.6 - box.top) / box.height;
    // …and full once you reach the bottom of the page
    const page = document.documentElement;
    const scrolled = window.scrollY / Math.max(1, page.scrollHeight - window.innerHeight);
    fill.style.setProperty('--p', Math.max(0.02, Math.min(1, Math.max(read, scrolled))).toFixed(4));
  }
  const queue = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue);
  update();

  // ---- free spots: "4 of 100 spots taken" ----
  fetch('/api/stats').then((r) => r.json()).then(({ members, freeSpots }) => {
    const total = freeSpots || 100;
    const taken = Math.min(members, total);
    $('#spots-text').textContent = taken >= total
      ? `All ${total} free spots are taken.`
      : `${taken} of ${total} spots taken.`;
    $('#spots-fill').style.setProperty('--fill', `${Math.max(taken / total, taken ? 0.02 : 0) * 100}%`);
    $('#spots').hidden = false;
  }).catch(() => {});

  // ---- members get "Enter the club" instead of join / log in ----
  fetch('/api/me').then((r) => r.json()).then(({ user }) => {
    if (!user) return;
    const target = user.username ? '/home' : '/setup';
    const label = user.username ? 'Enter the club' : 'Finish your profile';
    for (const id of ['#top-join', '#end-join']) {
      const a = $(id);
      a.href = target;
      a.querySelector('span').textContent = label;
    }
    $('#top-login').hidden = true;
    $('#end-login').hidden = true;
  }).catch(() => {});
})();
