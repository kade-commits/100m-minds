// The "THE WORLD IS YOURS" blimp drifting slowly across the night sky.
// It always travels nose-first (right to left) so the lettering never flips, bobs and tilts gently,
// and stays in the open sky above the title. Each crossing picks a new height and size for depth.
(() => {
  const el = document.getElementById('blimp');
  if (!el) return;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  let W = 0, H = 0, bw = 0, bh = 0;
  let x = 0, baseY = 0, scale = 1, speed = 20, t = 0, last = 0, rafId = 0;

  function measure() {
    W = window.innerWidth;
    H = window.innerHeight;
    bw = el.offsetWidth;
    bh = el.offsetHeight;
  }

  // Open sky between the top corner labels and the title.
  function skyBand() {
    const title = document.querySelector('.wordmark');
    const titleTop = title ? title.getBoundingClientRect().top : H * 0.4;
    const min = Math.max(64, H * 0.07);
    const max = Math.max(min, titleTop - bh * scale - 28);
    return [min, max];
  }

  function newCrossing(first) {
    scale = 0.85 + Math.random() * 0.2;
    const [min, max] = skyBand();
    baseY = min + Math.random() * (max - min);
    // About 45s across a phone, up to ~95s across a wide screen.
    const seconds = Math.min(95, Math.max(45, W / 18));
    speed = (W + bw * 1.2) / seconds;
    x = first ? W * (0.5 + Math.random() * 0.15) : W + 30;
  }

  function render() {
    const bob = Math.sin(t * 0.55) * 7 + Math.sin(t * 0.21) * 5;
    const tilt = Math.sin(t * 0.4) * 1.2;
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${(baseY + bob).toFixed(1)}px, 0) rotate(${tilt.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
  }

  function loop(now) {
    rafId = requestAnimationFrame(loop);
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0; // no jump after the tab was hidden
    last = now;
    t += dt;
    x -= speed * dt;
    if (x < -bw * scale - 40) newCrossing(false);
    render();
  }

  function start() {
    cancelAnimationFrame(rafId);
    last = 0;
    measure();
    newCrossing(true);
    if (reduceMotion.matches) {
      x = W * 0.55;
      render();
    } else {
      rafId = requestAnimationFrame(loop);
    }
    el.classList.add('is-flying');
  }

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      measure();
      const [min, max] = skyBand();
      baseY = Math.min(Math.max(baseY, min), max);
      if (reduceMotion.matches) { x = W * 0.55; render(); }
    }, 120);
  });
  reduceMotion.addEventListener?.('change', start);

  // Wait for the picture and the title font so the sky band is measured correctly.
  const ready = Promise.all([
    el.complete ? Promise.resolve() : new Promise((r) => el.addEventListener('load', r, { once: true })),
    document.fonts ? document.fonts.ready : Promise.resolve()
  ]);
  ready.then(start);
})();
