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
    $('#adjust-photo').hidden = true;
    $('#avatar-err').textContent = '';
  }

  if (editing && user.avatar && !avatars.includes(user.avatar)) {
    state.keepCurrent = true;
    markGrid(null);
    setPreview(user.avatar);
    $('#avatar-badge').hidden = false;
    $('#adjust-photo').hidden = false;
  } else if (editing && user.avatar) {
    chooseDefault(user.avatar);
  } else {
    chooseDefault(avatars[Math.floor(Math.random() * avatars.length)]);
  }

  // ---------- photo upload: move and zoom it to fit the circle ----------
  const cropper = createCropper();
  let photoSource = null; // the full photo behind the current crop, so it can be adjusted again

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });
  }

  function usePhoto(blob, source) {
    state.photoBlob = blob;
    state.defaultAvatar = null;
    state.keepCurrent = false;
    photoSource = source;
    markGrid(null);
    setPreview(URL.createObjectURL(blob));
    $('#avatar-badge').hidden = false;
    $('#remove-photo').hidden = false;
    $('#adjust-photo').hidden = false;
  }

  $('#avatar-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const err = $('#avatar-err');
    err.textContent = '';
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) { err.textContent = 'Use a JPG, PNG, WEBP or GIF image.'; return; }
    if (file.size > 15 * 1024 * 1024) { err.textContent = 'That image is over 15 MB. Try a smaller one.'; return; }
    const url = URL.createObjectURL(file);
    let img;
    try {
      img = await loadImage(url);
    } catch {
      URL.revokeObjectURL(url);
      err.textContent = 'We couldn’t read that image. Try another one.';
      return;
    }
    const result = await cropper.open(img);
    if (!result) { URL.revokeObjectURL(url); return; }
    if (photoSource?.url.startsWith('blob:')) URL.revokeObjectURL(photoSource.url);
    usePhoto(result.blob, { url, img, crop: result.crop });
  });

  // Reopen the editor on the same photo (or, when editing, on the photo already saved).
  $('#adjust-photo').addEventListener('click', async () => {
    let source = photoSource;
    if (!source && state.keepCurrent && user.avatar) {
      try {
        source = { url: user.avatar, img: await loadImage(user.avatar) };
      } catch {
        $('#avatar-err').textContent = 'We couldn’t load your photo. Try uploading it again.';
        return;
      }
    }
    if (!source) return;
    const result = await cropper.open(source.img, source.crop);
    if (result) usePhoto(result.blob, { ...source, crop: result.crop });
  });

  $('#remove-photo').addEventListener('click', () => chooseDefault(avatars[0]));

  function createCropper() {
    const dialog = $('#crop-dialog');
    const stage = $('#crop-stage');
    const view = $('#crop-img');
    const zoomInput = $('#crop-zoom');
    const MAX_ZOOM = Number(zoomInput.max);
    const OUT_SIZE = 512;
    const pointers = new Map();
    let img = null;
    let size = 0;  // the stage's width (and height) on screen
    let base = 1;  // scale at which the photo just covers the stage
    let zoom = 1;  // 1 = just covers, up to MAX_ZOOM
    let x = 0;     // photo's top-left corner, relative to the stage
    let y = 0;
    let pinch = null;
    let done = null;

    const scale = () => base * zoom;

    // Keep the photo covering the whole stage: no empty edges inside the crop.
    function render() {
      const k = scale();
      const w = img.naturalWidth * k;
      const h = img.naturalHeight * k;
      x = Math.min(0, Math.max(size - w, x));
      y = Math.min(0, Math.max(size - h, y));
      view.style.width = `${w}px`;
      view.style.height = `${h}px`;
      view.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      zoomInput.value = String(zoom);
      zoomInput.style.setProperty('--fill', `${((zoom - 1) / (MAX_ZOOM - 1)) * 100}%`);
    }

    // Zoom while keeping the point under the finger, cursor or centre still.
    function zoomTo(next, fx = size / 2, fy = size / 2) {
      next = Math.min(MAX_ZOOM, Math.max(1, next));
      const ratio = next / zoom;
      x = fx - (fx - x) * ratio;
      y = fy - (fy - y) * ratio;
      zoom = next;
      render();
    }

    // The crop as a square in the photo's own pixels, so it survives resizes and reopening.
    function getCrop() {
      const k = scale();
      return { sx: -x / k, sy: -y / k, side: size / k };
    }
    function setCrop(crop) {
      const shortSide = Math.min(img.naturalWidth, img.naturalHeight);
      base = size / shortSide;
      if (crop) {
        zoom = Math.min(MAX_ZOOM, Math.max(1, shortSide / crop.side));
        x = -crop.sx * scale();
        y = -crop.sy * scale();
      } else {
        zoom = 1;
        x = (size - img.naturalWidth * scale()) / 2;
        y = (size - img.naturalHeight * scale()) / 2;
      }
      render();
    }

    const local = (e) => {
      const r = stage.getBoundingClientRect();
      return { px: e.clientX - r.left, py: e.clientY - r.top };
    };
    function startPinch() {
      const [a, b] = [...pointers.values()];
      pinch = {
        dist: Math.hypot(a.px - b.px, a.py - b.py) || 1,
        zoom,
        mx: (a.px + b.px) / 2,
        my: (a.py + b.py) / 2
      };
    }

    stage.addEventListener('pointerdown', (e) => {
      if (!img || pointers.size >= 2) return;
      e.preventDefault();
      try { stage.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      pointers.set(e.pointerId, local(e));
      stage.classList.add('dragging');
      if (pointers.size === 2) startPinch();
    });
    stage.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      const prev = pointers.get(e.pointerId);
      const now = local(e);
      pointers.set(e.pointerId, now);
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const mx = (a.px + b.px) / 2;
        const my = (a.py + b.py) / 2;
        x += mx - pinch.mx;
        y += my - pinch.my;
        pinch.mx = mx;
        pinch.my = my;
        zoomTo(pinch.zoom * (Math.hypot(a.px - b.px, a.py - b.py) / pinch.dist), mx, my);
      } else if (pointers.size === 1) {
        x += now.px - prev.px;
        y += now.py - prev.py;
        render();
      }
    });
    const endPointer = (e) => {
      pointers.delete(e.pointerId);
      pinch = null;
      if (!pointers.size) stage.classList.remove('dragging');
    };
    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);

    stage.addEventListener('wheel', (e) => {
      if (!img) return;
      e.preventDefault();
      const { px, py } = local(e);
      const speed = e.deltaMode === 1 ? 0.05 : 0.0015;
      zoomTo(zoom * Math.exp(-e.deltaY * speed), px, py);
    }, { passive: false });

    stage.addEventListener('keydown', (e) => {
      if (!img) return;
      const step = e.shiftKey ? 40 : 10;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[e.key]) {
        e.preventDefault();
        x += moves[e.key][0];
        y += moves[e.key][1];
        render();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomTo(zoom * 1.1);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        zoomTo(zoom / 1.1);
      }
    });

    zoomInput.addEventListener('input', () => zoomTo(Number(zoomInput.value)));
    $('#zoom-in').addEventListener('click', () => zoomTo(zoom * 1.25));
    $('#zoom-out').addEventListener('click', () => zoomTo(zoom / 1.25));

    window.addEventListener('resize', () => {
      if (!dialog.open || !img) return;
      const crop = getCrop();
      size = stage.clientWidth;
      setCrop(crop);
    });

    async function exportBlob() {
      const { sx, sy, side } = getCrop();
      const out = Math.max(64, Math.min(OUT_SIZE, Math.round(side)));
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = out;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, sx, sy, side, side, 0, 0, out, out);
      let blob = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.9));
      if (!blob || blob.type !== 'image/webp') blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
      if (!blob) throw new Error('export failed');
      return blob;
    }

    function finish(result) {
      if (dialog.open) dialog.close();
      pointers.clear();
      pinch = null;
      stage.classList.remove('dragging');
      const resolve = done;
      done = null;
      resolve?.(result);
    }

    $('#crop-cancel').addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    $('#crop-save').addEventListener('click', async () => {
      const btn = $('#crop-save');
      btn.disabled = true;
      try {
        const crop = getCrop();
        finish({ blob: await exportBlob(), crop });
      } catch {
        finish(null);
        $('#avatar-err').textContent = 'We couldn’t use that image. Try another one.';
      } finally {
        btn.disabled = false;
      }
    });

    return {
      open(image, crop) {
        if (done) finish(null);
        img = image;
        view.src = image.src;
        dialog.showModal();
        size = stage.clientWidth;
        setCrop(crop);
        stage.focus({ preventScroll: true });
        return new Promise((resolve) => { done = resolve; });
      }
    };
  }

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
