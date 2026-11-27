(async () => {
  const $ = (s) => document.querySelector(s);
  const ICONS = {
    ok: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    bad: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    busy: '<span class="spinner" style="width:14px;height:14px;color:var(--text-3)"></span>'
  };
  const USERNAME_RE = /^[a-z0-9_.]{3,20}$/i;

  const { user } = await fetch('/api/me').then((r) => r.json());
  if (!user) { location.href = '/?login=1'; return; }
  const { avatars, levels } = await fetch('/api/profile-options').then((r) => r.json());

  const state = {
    level: null,         // one of the entrepreneur level ids
    defaultAvatar: null, // one of ours
    photoBlob: null,     // an uploaded, cropped photo
    keepCurrent: false,  // editing and keeping an already-uploaded photo
    usernameOk: false,
    checking: null
  };
  const editing = Boolean(user.username);
  // Where "Back" and "Save changes" return to (only our own app pages).
  const backParam = new URLSearchParams(location.search).get('back') || '';
  const backTo = /^\/(home|chat|messages|learn)(\?[\w=%.&-]*)?$/.test(backParam) ? backParam : '/home';
  const uname = $('#username');
  const grid = $('#avatar-grid');

  // ---------- edit mode ----------
  if (editing) {
    document.title = document.title.replace('Set up', 'Edit');
    $('#setup-title').textContent = 'Edit your profile';
    $('#setup-sub').textContent = 'Changes show up for everyone straight away.';
    $('#steps').hidden = true;
    $('#back-link').hidden = false;
    $('#back-link').href = backTo;
    setSubmitLabel('Save changes');
    uname.value = user.username;
    state.usernameOk = true;
  }

  // ---------- default avatars ----------
  const options = avatars.map((src, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'avatar-option';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', 'false');
    btn.setAttribute('aria-label', `Avatar ${i + 1}`);
    btn.tabIndex = -1;
    btn.dataset.src = src;
    btn.innerHTML = `<img src="${src}" alt="" width="64" height="64">`;
    btn.addEventListener('click', () => chooseDefault(src));
    grid.appendChild(btn);
    return btn;
  });

  grid.addEventListener('keydown', (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    const i = options.indexOf(document.activeElement);
    const next = options[(i + keys[e.key] + options.length) % options.length];
    next.focus();
    chooseDefault(next.dataset.src);
  });

  function setPreview(src) {
    for (const img of [$('#avatar-preview'), $('#pv-avatar')]) img.src = src;
    const big = $('#avatar-preview');
    big.classList.remove('pop');
    void big.offsetWidth;
    big.classList.add('pop');
  }

  function markGrid(src) {
    options.forEach((o) => {
      const on = o.dataset.src === src;
      o.setAttribute('aria-checked', String(on));
      o.tabIndex = on ? 0 : -1;
    });
    if (!src) options[0].tabIndex = 0;
  }

  function chooseDefault(src) {
    state.defaultAvatar = src;
    state.photoBlob = null;
    state.keepCurrent = false;
    markGrid(src);
    setPreview(src);
    $('#avatar-badge').hidden = true;
    $('#remove-photo').hidden = true;
    $('#avatar-err').textContent = '';
  }

  if (editing && user.avatar && !avatars.includes(user.avatar)) {
    state.keepCurrent = true;
    markGrid(null);
    setPreview(user.avatar);
    $('#avatar-badge').hidden = false;
  } else if (editing && user.avatar) {
    chooseDefault(user.avatar);
  } else {
    chooseDefault(avatars[Math.floor(Math.random() * avatars.length)]);
  }

  // ---------- photo upload ----------
  async function squareCrop(file, size) {
    const bmp = await createImageBitmap(file);
    const side = Math.min(bmp.width, bmp.height);
    const out = Math.min(size, side);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = out;
    canvas.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, out, out);
    bmp.close?.();
    let blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.9));
    if (!blob || blob.type !== 'image/webp') blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    return blob;
  }

  $('#avatar-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const err = $('#avatar-err');
    err.textContent = '';
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) { err.textContent = 'Use a JPG, PNG, WEBP or GIF image.'; return; }
    if (file.size > 15 * 1024 * 1024) { err.textContent = 'That image is over 15 MB. Try a smaller one.'; return; }
    try {
      state.photoBlob = await squareCrop(file, 512);
      state.defaultAvatar = null;
      state.keepCurrent = false;
      markGrid(null);
      setPreview(URL.createObjectURL(state.photoBlob));
      $('#avatar-badge').hidden = false;
      $('#remove-photo').hidden = false;
    } catch {
      err.textContent = 'We couldn’t read that image. Try another one.';
    }
  });

  $('#remove-photo').addEventListener('click', () => chooseDefault(avatars[0]));

  // ---------- username ----------
  const status = $('#username-status');
  const stateIcon = $('#username-state');
  const defaultHint = status.textContent;
  let seq = 0;
  let timer;

  function setUsernameState(kind, message) {
    stateIcon.className = 'username-state ' + (kind || '');
    stateIcon.innerHTML = kind ? ICONS[kind] : '';
    status.className = 'hint' + (kind === 'ok' ? ' ok' : '');
    status.textContent = kind === 'ok' ? message : defaultHint;
    $('#username-err').textContent = kind === 'bad' ? message : '';
    uname.setAttribute('aria-invalid', kind === 'bad' ? 'true' : 'false');
  }

  async function checkUsername() {
    const value = uname.value.trim();
    const mine = ++seq;
    state.usernameOk = false;
    if (!value) { setUsernameState(null); return; }
    if (!USERNAME_RE.test(value)) {
      setUsernameState(value.length < 3 ? null : 'bad', '3–20 characters: letters, numbers, _ or .');
      return;
    }
    if (editing && value.toLowerCase() === user.username.toLowerCase()) {
      state.usernameOk = true;
      setUsernameState('ok', 'That’s your current username.');
      return;
    }
    setUsernameState('busy');
    try {
      const res = await fetch('/api/username-available?u=' + encodeURIComponent(value)).then((r) => r.json());
      if (mine !== seq) return;
      state.usernameOk = res.available;
      setUsernameState(res.available ? 'ok' : 'bad', res.available ? `@${value} is yours if you want it.` : res.reason);
    } catch {
      if (mine === seq) setUsernameState(null);
    }
  }

  uname.addEventListener('input', () => {
    const cleaned = uname.value.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_.]/g, '');
    if (cleaned !== uname.value) uname.value = cleaned;
    $('#pv-name').textContent = cleaned || 'yourname';
    clearTimeout(timer);
    state.usernameOk = false;
    state.checking = new Promise((resolve) => { timer = setTimeout(() => checkUsername().then(resolve), 350); });
  });
  if (editing) $('#pv-name').textContent = user.username;

  // ---------- entrepreneur level ----------
  const levelList = $('#levels');
  for (const lvl of levels) {
    const label = document.createElement('label');
    label.className = 'level';
    label.innerHTML = `<input type="radio" name="level" value="${lvl.id}">
      <span class="level-icon" aria-hidden="true">${lvl.icon}</span>
      <span class="level-text"><strong></strong><span></span></span>
      <span class="level-radio" aria-hidden="true"></span>`;
    label.querySelector('strong').textContent = lvl.label;
    label.querySelector('.level-text span').textContent = lvl.hint;
    levelList.appendChild(label);
  }

  function chooseLevel(id) {
    const lvl = levels.find((l) => l.id === id);
    state.level = lvl ? lvl.id : null;
    const radio = levelList.querySelector(`input[value="${id}"]`);
    if (radio) radio.checked = true;
    const tag = $('#pv-level');
    tag.hidden = !lvl;
    if (lvl) tag.textContent = `${lvl.icon} ${lvl.label}`;
    $('#level-err').textContent = '';
  }
  levelList.addEventListener('change', (e) => chooseLevel(e.target.value));
  if (editing && user.level) chooseLevel(user.level);
  $('#pv-time').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  // ---------- submit ----------
  function setSubmitLabel(label, busy) {
    const btn = $('#submit');
    btn.disabled = Boolean(busy);
    btn.innerHTML = busy
      ? `<span class="spinner" aria-hidden="true"></span><span>${label}</span>`
      : `<span class="roll"><span data-text="${label}">${label}</span></span>`;
  }
  const idleLabel = editing ? 'Save changes' : 'Enter the chat →';

  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#form-error').textContent = '';
    if (state.checking) await state.checking;
    if (!uname.value.trim()) { setUsernameState('bad', 'Pick a username.'); uname.focus(); return; }
    if (!state.usernameOk) { if (!$('#username-err').textContent) await checkUsername(); if (!state.usernameOk) { uname.focus(); return; } }
    if (!state.photoBlob && !state.defaultAvatar && !state.keepCurrent) {
      $('#avatar-err').textContent = 'Upload a photo or pick an avatar.';
      return;
    }
    if (!state.level) {
      $('#level-err').textContent = 'Pick the level that fits you best.';
      levelList.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }

    const form = new FormData();
    form.append('username', uname.value.trim());
    form.append('level', state.level);
    if (state.photoBlob) form.append('avatar', state.photoBlob, state.photoBlob.type === 'image/webp' ? 'avatar.webp' : 'avatar.jpg');
    else if (state.defaultAvatar) form.append('defaultAvatar', state.defaultAvatar);

    setSubmitLabel(editing ? 'Saving…' : 'Setting things up…', true);
    try {
      const res = await fetch('/api/profile', { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (res.ok) { location.href = editing ? backTo : '/home'; return; }
      if (res.status === 401) { location.href = '/?login=1'; return; }
      if (data.errors?.username) { setUsernameState('bad', data.errors.username); uname.focus(); }
      if (data.errors?.avatar) $('#avatar-err').textContent = data.errors.avatar;
      if (data.errors?.level) $('#level-err').textContent = data.errors.level;
      if (data.error) $('#form-error').textContent = data.error;
    } catch {
      $('#form-error').textContent = 'Can’t reach the server. Check your connection.';
    }
    setSubmitLabel(idleLabel);
  });

  if (!editing) uname.focus();
})();
