// Admin dashboard: every account, signups over the last 30 days, live updates and signup alerts.
(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
  const DAY = 864e5;

  const state = { members: [], online: new Set(), freeSpots: 100, levels: new Map(), filter: 'all', sort: 'new', query: '' };

  // ---------------------------------------------------------------- time
  const dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
  const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
  function ago(ts) {
    if (!ts) return 'Never';
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 60) return 'Just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    const days = Math.floor(s / 86400);
    return days === 1 ? 'Yesterday' : `${days} days ago`;
  }
  const dateTime = (ts) => new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  let toastTimer;
  function toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.hidden = false;
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
  }

  // ---------------------------------------------------------------- stats
  function renderStats() {
    const m = state.members;
    const today = startOfToday();
    const total = m.length;
    const done = m.filter((x) => x.profileDone).length;
    const newToday = m.filter((x) => x.joinedAt >= today).length;
    const yesterday = m.filter((x) => x.joinedAt >= today - DAY && x.joinedAt < today).length;
    const week = m.filter((x) => x.joinedAt >= today - 6 * DAY).length;
    const month = m.filter((x) => x.joinedAt >= today - 29 * DAY).length;
    const online = m.filter((x) => state.online.has(x.id)).length;
    const activeToday = m.filter((x) => state.online.has(x.id) || (x.lastSeenAt && x.lastSeenAt >= today)).length;
    const taken = Math.min(done, state.freeSpots);
    const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

    const tiles = [
      { label: 'Accounts', value: total, sub: `+${week} this week` },
      { label: 'Finished profile', value: done, sub: `${total - done} still setting up`, bar: pct(done, total) },
      { label: 'New today', value: newToday, sub: `Yesterday: ${yesterday}` },
      { label: 'Last 7 days', value: week, sub: `Last 30 days: ${month}` },
      { label: 'Online now', value: online, sub: `Active today: ${activeToday}` },
      { label: 'Free spots left', value: Math.max(0, state.freeSpots - done), sub: `${taken} / ${state.freeSpots} taken`, bar: pct(taken, state.freeSpots) }
    ];
    $('#stats').innerHTML = tiles.map((t) => `<div class="stat">
      <div class="stat-label">${esc(t.label)}</div>
      <div class="stat-value">${t.value.toLocaleString()}</div>
      ${t.bar != null ? `<div class="stat-bar" aria-hidden="true"><i style="width:${t.bar}%"></i></div>` : ''}
      <div class="stat-sub">${esc(t.sub)}</div>
    </div>`).join('');
  }

  // ---------------------------------------------------------------- chart: signups per day
  const chartEl = $('#chart');
  const tip = $('#chart-tip');
  let days = [];

  function niceMax(n) {
    if (n <= 4) return 4;
    const steps = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
    return steps.find((s) => s >= n) || Math.ceil(n / 1000) * 1000;
  }

  function renderChart() {
    const today = startOfToday();
    const counts = new Map();
    for (const m of state.members) counts.set(dayKey(m.joinedAt), (counts.get(dayKey(m.joinedAt)) || 0) + 1);
    // Step back by calendar date (not 24 h), so daylight-saving changes don't shift the days.
    days = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(today);
      date.setDate(date.getDate() - (29 - i));
      return { ts: date.getTime(), count: counts.get(dayKey(date.getTime())) || 0 };
    });
    const total = days.reduce((n, d) => n + d.count, 0);
    $('#chart-total').textContent = `${total} signup${total === 1 ? '' : 's'}`;

    const W = Math.max(280, chartEl.clientWidth);
    const H = 190;
    const pad = { l: 28, r: 4, t: 10, b: 24 };
    const plotW = W - pad.l - pad.r;
    const plotH = H - pad.t - pad.b;
    const max = niceMax(Math.max(...days.map((d) => d.count)));
    const col = plotW / days.length;
    const barW = Math.max(2, col - 2); // a 2px gap between bars
    const y = (v) => pad.t + plotH - (v / max) * plotH;

    const grid = [0, max / 2, max].map((v) => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>
      <text class="axis-text" x="${pad.l - 8}" y="${y(v) + 3.5}" text-anchor="end">${Number.isInteger(v) ? v : ''}</text>`).join('');

    const bars = days.map((d, i) => {
      const x = pad.l + i * col + (col - barW) / 2;
      let shape = '';
      if (d.count) {
        const top = y(d.count);
        const h = pad.t + plotH - top;
        const r = Math.min(4, barW / 2, h);
        shape = `<path class="bar${i === days.length - 1 ? ' today' : ''}" data-i="${i}" d="M${x},${top + h} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${top + h} Z"/>`;
      }
      return `<rect class="col" data-i="${i}" x="${pad.l + i * col}" y="${pad.t}" width="${col}" height="${plotH}" fill="transparent"/>${shape}`;
    }).join('');

    const fmt = (ts) => new Date(ts).toLocaleDateString([], { day: 'numeric', month: 'short' });
    const labels = days.map((d, i) => ((29 - i) % 7 === 0
      ? `<text class="axis-text" x="${pad.l + i * col + col / 2}" y="${H - 6}" text-anchor="${i === days.length - 1 ? 'end' : 'middle'}">${i === days.length - 1 ? 'Today' : fmt(d.ts)}</text>`
      : '')).join('');

    const busiest = days.reduce((a, b) => (b.count > a.count ? b : a), days[0]);
    const summary = total
      ? `${total} signups in the last 30 days. Busiest day: ${fmt(busiest.ts)} with ${busiest.count}.`
      : 'No signups in the last 30 days.';
    chartEl.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(summary)}">
      <rect class="col-hover" id="col-hover" x="0" y="${pad.t}" width="${col}" height="${plotH}" visibility="hidden"/>
      ${grid}${bars}${labels}</svg>`;
    chartEl.dataset.col = col;
    chartEl.dataset.padL = pad.l;
  }

  function showTip(i) {
    const d = days[i];
    if (!d) return;
    const col = Number(chartEl.dataset.col);
    const x = Number(chartEl.dataset.padL) + i * col;
    const hover = $('#col-hover');
    hover.setAttribute('x', x);
    hover.setAttribute('visibility', 'visible');
    chartEl.querySelectorAll('.bar.hover').forEach((b) => b.classList.remove('hover'));
    chartEl.querySelector(`.bar[data-i="${i}"]`)?.classList.add('hover');
    const label = new Date(d.ts).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    tip.innerHTML = `<strong>${d.count} signup${d.count === 1 ? '' : 's'}</strong> <span>· ${esc(label)}</span>`;
    tip.hidden = false;
    const svg = chartEl.querySelector('svg').getBoundingClientRect();
    const card = $('.chart-card').getBoundingClientRect();
    const scale = svg.width / Number(chartEl.querySelector('svg').viewBox.baseVal.width);
    const left = svg.left - card.left + (x + col / 2) * scale;
    const top = svg.top - card.top + 10;
    tip.style.left = `${Math.min(card.width - 70, Math.max(70, left))}px`;
    tip.style.top = `${top}px`;
  }
  function hideTip() {
    tip.hidden = true;
    $('#col-hover')?.setAttribute('visibility', 'hidden');
    chartEl.querySelectorAll('.bar.hover').forEach((b) => b.classList.remove('hover'));
  }
  chartEl.addEventListener('pointermove', (e) => {
    const t = e.target.closest('[data-i]');
    if (t) showTip(Number(t.dataset.i)); else hideTip();
  });
  chartEl.addEventListener('pointerleave', hideTip);

  // ---------------------------------------------------------------- members table
  function levelText(id) {
    const l = state.levels.get(id);
    return l ? `${l.icon} ${l.label}` : '';
  }

  function activityText(m) {
    const parts = [[m.posts, 'post'], [m.comments, 'comment'], [m.messages, 'msg'], [m.friends, 'friend']]
      .filter(([n]) => n > 0).map(([n, w]) => `${n}<span> ${w}${n === 1 ? '' : 's'}</span>`);
    return parts.length ? parts.join('<span> · </span>') : '<span>—</span>';
  }

  function rowHtml(m) {
    const online = state.online.has(m.id);
    const initial = esc((m.name || '?').trim().charAt(0).toUpperCase());
    const avatar = m.profileDone && m.avatar
      ? `<img class="avatar" src="${esc(m.avatar)}" alt="" width="34" height="34" loading="lazy">`
      : `<span class="placeholder" aria-hidden="true">${initial}</span>`;
    const title = m.profileDone ? `@${esc(m.username)}` : esc(m.name);
    const asked = m.resetRequestedAt
      ? ` <span class="chip-reset" title="Asked ${esc(dateTime(m.resetRequestedAt))}">Needs a new password</span>` : '';
    const sub = (m.profileDone ? esc(m.name) : '<span class="chip-setup">Setting up profile</span>') + asked;
    return `<tr data-id="${esc(m.id)}">
      <td class="c-who"><div class="m-who"><span class="m-avatar">${avatar}${online ? '<i class="dot" title="Online now"></i>' : ''}</span>
        <span class="m-names"><strong>${title}</strong><span>${sub}</span></span></div></td>
      <td class="c-email m-email" data-label="Email"><a href="mailto:${esc(m.email)}">${esc(m.email)}</a></td>
      <td class="m-muted" data-label="Age" title="Born ${esc(m.dob)}">${Number.isFinite(m.age) ? m.age : '—'}</td>
      <td class="m-muted" data-label="Level">${esc(levelText(m.level)) || '—'}</td>
      <td class="m-time" data-label="Joined" title="${esc(dateTime(m.joinedAt))}">${ago(m.joinedAt)}<small>${esc(new Date(m.joinedAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }))}</small></td>
      <td class="${online ? 'm-online' : 'm-time'}" data-label="Last active"${m.lastSeenAt && !online ? ` title="${esc(dateTime(m.lastSeenAt))}"` : ''}>${online ? 'Online now' : ago(m.lastSeenAt)}</td>
      <td class="m-activity" data-label="Activity">${activityText(m)}</td>
      <td class="c-actions" data-label="Password"><button class="btn ${m.resetRequestedAt ? 'btn-primary' : 'btn-ghost'} btn-xs" type="button" data-reset="${esc(m.id)}">Reset link</button></td>
    </tr>`;
  }

  function visibleMembers() {
    const q = state.query.toLowerCase();
    let list = state.members.filter((m) => (state.filter === 'members' ? m.profileDone : state.filter === 'setup' ? !m.profileDone : true));
    if (q) list = list.filter((m) => [m.name, m.email, m.username].some((v) => (v || '').toLowerCase().includes(q)));
    const lastActive = (m) => (state.online.has(m.id) ? Infinity : m.lastSeenAt || 0);
    const sorters = {
      new: (a, b) => b.joinedAt - a.joinedAt,
      old: (a, b) => a.joinedAt - b.joinedAt,
      active: (a, b) => lastActive(b) - lastActive(a),
      name: (a, b) => (a.username || a.name).localeCompare(b.username || b.name, undefined, { sensitivity: 'base' })
    };
    return list.sort(sorters[state.sort]);
  }

  function renderTable(flashId) {
    const list = visibleMembers();
    $('#members-body').innerHTML = list.map(rowHtml).join('');
    $('#members-empty').hidden = list.length > 0;
    $('#members-count').textContent = list.length === state.members.length
      ? `${state.members.length} total` : `${list.length} of ${state.members.length}`;
    if (flashId) $(`#members-body tr[data-id="${CSS.escape(flashId)}"]`)?.classList.add('flash');
  }

  function renderAll(flashId) {
    renderStats();
    renderChart();
    renderTable(flashId);
  }

  $('#member-search').addEventListener('input', (e) => { state.query = e.target.value.trim(); renderTable(); });
  $('#member-sort').addEventListener('change', (e) => { state.sort = e.target.value; renderTable(); });
  for (const b of document.querySelectorAll('[data-filter]')) {
    b.addEventListener('click', () => {
      state.filter = b.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      renderTable();
    });
  }

  // ---------------------------------------------------------------- password reset links
  const resetDialog = $('#reset-dialog');
  $('#members-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-reset]');
    if (!btn) return;
    const m = state.members.find((x) => x.id === btn.dataset.reset);
    if (!m) return;
    btn.disabled = true;
    let res, data;
    try {
      res = await fetch('/api/admin/reset-link', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: m.id })
      });
      data = await res.json().catch(() => ({}));
    } catch {
      data = { error: 'Can’t reach the server. Try again.' };
    }
    btn.disabled = false;
    if (!res?.ok) return toast(data.error || 'Couldn’t make a link. Try again.');

    const first = m.name.split(' ')[0];
    const who = m.profileDone ? `@${m.username}` : m.name;
    $('#reset-title').textContent = `Reset link for ${who}`;
    $('#reset-text').textContent = `Send it to ${first} at ${m.email}. It works once, for the next ${data.hours} hours, `
      + 'and logs them out everywhere else when they use it. Anyone with the link can set the password, so send it only to them.';
    $('#reset-link').value = data.link;
    const subject = 'Set a new password for $100M Minds';
    const body = `Hi ${first},\n\nHere’s your link to set a new password for $100M Minds:\n\n${data.link}\n\n`
      + `It works once, for the next ${data.hours} hours.\n`;
    $('#reset-email').href = `mailto:${encodeURIComponent(m.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    $('#reset-copy').textContent = 'Copy link';
    resetDialog.showModal();
    $('#reset-link').select();
  });
  $('#reset-copy').addEventListener('click', async () => {
    const input = $('#reset-link');
    try {
      await navigator.clipboard.writeText(input.value);
    } catch {
      input.select();
      document.execCommand('copy');
    }
    $('#reset-copy').textContent = 'Copied';
  });
  $('#reset-done').addEventListener('click', () => resetDialog.close());
  resetDialog.addEventListener('click', (e) => { if (e.target === resetDialog) resetDialog.close(); });
  resetDialog.addEventListener('close', () => { $('#reset-link').value = ''; }); // don't leave the link lying around

  // ---------------------------------------------------------------- data + live updates
  async function load() {
    const res = await fetch('/api/admin/overview');
    if (res.status === 401) { location.href = '/?login=1'; return; }
    if (!res.ok) { $('#live-status').textContent = 'Couldn’t load members. Refresh to try again.'; return; }
    const data = await res.json();
    state.members = data.members;
    state.online = new Set(data.online);
    state.freeSpots = data.freeSpots;
    state.levels = new Map(data.levels.map((l) => [l.id, l]));
    renderAll();
  }

  const socket = io({ transports: ['websocket', 'polling'] });
  const setLive = (on) => {
    $('.live-line').classList.toggle('offline', !on);
    $('#live-status').textContent = on ? 'Live · new signups appear here instantly' : 'Reconnecting…';
  };
  socket.on('connect', () => { setLive(true); load(); });
  socket.on('disconnect', (reason) => {
    setLive(false);
    if (reason === 'io server disconnect') socket.connect(); // logged out elsewhere: reconnecting finds out
  });
  socket.on('connect_error', (err) => { if (err?.message === 'unauthorized') location.href = '/?login=1'; else setLive(false); });

  socket.on('admin:signup', (m) => {
    if (state.members.some((x) => x.id === m.id)) return;
    state.members.unshift(m);
    renderAll(m.id);
    toast(`New signup: ${m.name.split(' ')[0]}${Number.isFinite(m.age) ? `, ${m.age}` : ''}`);
  });
  socket.on('admin:member', (m) => {
    const i = state.members.findIndex((x) => x.id === m.id);
    if (i >= 0) state.members[i] = { ...state.members[i], ...m };
    else state.members.unshift(m);
    renderAll(m.id);
  });
  socket.on('admin:presence', ({ userId, online, lastSeenAt }) => {
    if (online) state.online.add(userId);
    else state.online.delete(userId);
    const m = state.members.find((x) => x.id === userId);
    if (m && lastSeenAt) m.lastSeenAt = lastSeenAt;
    if (m && online) m.lastSeenAt = Date.now();
    renderStats();
    renderTable();
  });

  // Keep "5 min ago" honest, and redraw the chart when the window size changes.
  setInterval(() => { if (state.members.length) renderAll(); }, 60_000);
  let resizeTimer;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(renderChart, 150); });

  // ---------------------------------------------------------------- signup alerts (push notifications)
  const alertsBtn = $('#alerts-btn');
  const testBtn = $('#alerts-test');
  const note = $('#alerts-note');
  let registration = null;

  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isInstalled = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  function showNote(text) { note.textContent = text; note.hidden = !text; }

  function setAlertsState(on) {
    alertsBtn.hidden = false;
    alertsBtn.classList.toggle('is-on', on);
    alertsBtn.textContent = on ? 'Signup alerts on · Turn off' : 'Turn on signup alerts';
    testBtn.hidden = !on;
  }

  const keyBytes = (base64) => {
    const pad = '='.repeat((4 - (base64.length % 4)) % 4);
    const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };

  async function initAlerts() {
    if (isIos && !isInstalled) {
      alertsBtn.hidden = true;
      showNote('To get signup alerts on your iPhone: open 100mminds.com in Safari, tap Share → Add to Home Screen, open the app from your home screen, then come back to this page and turn alerts on.');
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      showNote('This browser can’t show notifications. Try Chrome, Edge or Firefox, or the app on your phone’s home screen.');
      return;
    }
    try {
      registration = await navigator.serviceWorker.register('/sw.js');
      const sub = await registration.pushManager.getSubscription();
      setAlertsState(Boolean(sub));
      if (Notification.permission === 'denied') showNote('Notifications are blocked for this site. Allow them in your browser’s site settings, then refresh.');
    } catch {
      showNote('Couldn’t set up notifications in this browser.');
    }
  }

  async function turnOn() {
    showNote('');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      showNote(permission === 'denied'
        ? 'Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.'
        : 'Notifications weren’t allowed. Press the button again when you’re ready.');
      return;
    }
    const { publicKey } = await fetch('/api/push/key').then((r) => r.json());
    const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    const res = await fetch('/api/push/subscribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() })
    });
    if (!res.ok) { await sub.unsubscribe(); showNote('Couldn’t turn alerts on. Try again.'); return; }
    setAlertsState(true);
    toast('Signup alerts are on for this device. Sending a test…');
    sendTest();
  }

  async function turnOff() {
    const sub = await registration.pushManager.getSubscription();
    if (sub) {
      await fetch('/api/push/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe();
    }
    setAlertsState(false);
    toast('Signup alerts are off for this device.');
  }

  async function sendTest() {
    const res = await fetch('/api/push/test', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) showNote(data.error || 'The test didn’t send.');
  }

  alertsBtn.addEventListener('click', async () => {
    alertsBtn.disabled = true;
    try {
      if (alertsBtn.classList.contains('is-on')) await turnOff(); else await turnOn();
    } catch {
      showNote('Something went wrong setting up notifications. Refresh and try again.');
    } finally {
      alertsBtn.disabled = false;
    }
  });
  testBtn.addEventListener('click', () => { sendTest(); toast('Test sent. It should pop up in a few seconds.'); });

  initAlerts();
})();
