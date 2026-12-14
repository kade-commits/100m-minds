(() => {
  const script = document.currentScript;
  const AGE_MIN = Number(script.dataset.ageMin);
  const AGE_MAX = Number(script.dataset.ageMax);
  const APP_NAME = script.dataset.appName;
  const $ = (s) => document.querySelector(s);

  async function post(url, body) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
      });
      return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
    } catch {
      return { ok: false, status: 0, data: { error: 'Can’t reach the server. Check your connection.' } };
    }
  }

  // ---------- who's here ----------
  let me = null; // the signed-in user, if any

  // ---------- sign-up / log-in dialog ----------
  const dialog = $('#join-dialog');
  const panes = { signup: $('#pane-signup'), login: $('#pane-login'), forgot: $('#pane-forgot'), sent: $('#pane-sent') };

  function showPane(name) {
    // Carry a typed email from "Log in" over to "Forgot password"
    if (name === 'forgot' && !$('#fp-email').value) $('#fp-email').value = $('#li-email').value.trim();
    for (const [key, el] of Object.entries(panes)) el.hidden = key !== name;
    panes[name].querySelector('input, .btn')?.focus();
  }
  function openDialog(name) {
    if (!dialog.open) dialog.showModal();
    showPane(name);
  }

  $('#dialog-close').addEventListener('click', () => dialog.close());
  // Click on the dimmed backdrop closes it.
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) dialog.close();
  });
  dialog.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-show]');
    if (btn) showPane(btn.dataset.show);
  });

  // Main button: join, or straight into the chat if already signed in.
  $('#enter-btn').addEventListener('click', () => {
    if (me) location.href = me.username ? '/home' : '/setup';
    else openDialog('signup');
  });

  // Corner button: log in, or log out if already signed in.
  $('#header-login').addEventListener('click', async () => {
    if (!me) return openDialog('login');
    await post('/api/logout');
    setSignedIn(null);
  });

  function setSignedIn(user) {
    me = user;
    $('#header-login').textContent = user ? 'Log out' : 'Log in';
    $('#enter-label').textContent = !user ? 'Join the club' : user.username ? 'Enter the club' : 'Finish your profile';
    loadStats();
  }

  // Show / hide password
  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      btn.style.color = showing ? '' : 'var(--accent)';
    });
  });

  // ---------- date of birth limits ----------
  const dob = $('#su-dob');
  const iso = (d) => d.toISOString().slice(0, 10);
  const today = new Date();
  dob.max = iso(new Date(Date.UTC(today.getFullYear() - AGE_MIN, today.getMonth(), today.getDate())));
  dob.min = iso(new Date(Date.UTC(today.getFullYear() - AGE_MAX - 1, today.getMonth(), today.getDate() + 1)));

  function ageFrom(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) return NaN;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    let age = today.getFullYear() - y;
    if (today.getMonth() + 1 < mo || (today.getMonth() + 1 === mo && today.getDate() < d)) age--;
    return age;
  }

  // ---------- field errors ----------
  function setError(id, message) {
    const input = document.getElementById(id);
    const slot = document.getElementById(id + '-err');
    if (slot) slot.textContent = message || '';
    if (input) input.setAttribute('aria-invalid', message ? 'true' : 'false');
  }
  function clearErrors(form) {
    form.querySelectorAll('.error').forEach((el) => (el.textContent = ''));
    form.querySelectorAll('[aria-invalid]').forEach((el) => el.setAttribute('aria-invalid', 'false'));
    form.querySelector('.form-error').textContent = '';
  }
  document.querySelectorAll('#signup-form .input').forEach((input) => {
    input.addEventListener('input', () => setError(input.id, ''));
  });

  function busy(button, isBusy, label) {
    button.disabled = isBusy;
    button.innerHTML = isBusy
      ? `<span class="spinner" aria-hidden="true"></span><span>${label}</span>`
      : `<span class="roll"><span data-text="${label}">${label}</span></span>`;
  }

  // ---------- sign up ----------
  const signupForm = $('#signup-form');
  signupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(signupForm);
    const body = {
      name: $('#su-name').value.trim(),
      email: $('#su-email').value.trim(),
      password: $('#su-password').value,
      dob: dob.value
    };

    const errors = {};
    if (!body.name) errors['su-name'] = 'Enter your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email)) errors['su-email'] = 'Enter a valid email.';
    if (body.password.length < 8) errors['su-password'] = 'Use at least 8 characters.';
    const age = ageFrom(body.dob);
    if (Number.isNaN(age)) errors['su-dob'] = 'Enter your date of birth.';
    else if (age < AGE_MIN || age > AGE_MAX) errors['su-dob'] = `${APP_NAME} is only for ages ${AGE_MIN}–${AGE_MAX}.`;
    if (Object.keys(errors).length) {
      for (const [id, msg] of Object.entries(errors)) setError(id, msg);
      document.getElementById(Object.keys(errors)[0]).focus();
      return;
    }

    const btn = $('#su-submit');
    busy(btn, true, 'Creating your account…');
    const { ok, data } = await post('/api/signup', body);
    if (ok) {
      busy(btn, true, 'You’re in. Setting up…');
      window.location.href = data.next || '/setup';
      return;
    }
    busy(btn, false, 'Join for free');
    if (data.errors) {
      const map = { name: 'su-name', email: 'su-email', password: 'su-password', dob: 'su-dob' };
      for (const [k, msg] of Object.entries(data.errors)) setError(map[k], msg);
      document.getElementById(map[Object.keys(data.errors)[0]])?.focus();
    } else {
      $('#su-error').textContent = data.error || 'Something went wrong. Try again.';
    }
  });

  // ---------- log in ----------
  const loginForm = $('#login-form');
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(loginForm);
    const email = $('#li-email').value.trim();
    const password = $('#li-password').value;
    if (!email || !password) {
      $('#li-error').textContent = 'Enter your email and password.';
      return;
    }
    const btn = $('#li-submit');
    busy(btn, true, 'Logging in…');
    const { ok, data } = await post('/api/login', { email, password });
    if (ok) {
      window.location.href = data.next || '/home';
      return;
    }
    busy(btn, false, 'Log in');
    $('#li-error').textContent = data.error || 'Something went wrong. Try again.';
  });

  // ---------- forgot password ----------
  const forgotForm = $('#forgot-form');
  $('#fp-email').addEventListener('input', () => setError('fp-email', ''));
  forgotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(forgotForm);
    const email = $('#fp-email').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError('fp-email', 'Enter the email you joined with.');
      $('#fp-email').focus();
      return;
    }
    const btn = $('#fp-submit');
    busy(btn, true, 'Sending…');
    const { ok, data } = await post('/api/password/forgot', { email });
    busy(btn, false, 'Get a reset link');
    if (!ok) {
      if (data.errors?.email) setError('fp-email', data.errors.email);
      else $('#fp-error').textContent = data.error || 'Something went wrong. Try again.';
      return;
    }
    // Same answer whether or not the email has an account, so nobody can use this to look people up.
    $('#sent-title').textContent = data.emailed ? 'Check your email' : 'Request sent';
    $('#sent-text').textContent = data.emailed
      ? `If ${email} has an account, a link to set a new password is on its way. It works for an hour. Check your spam folder if you can’t see it.`
      : `If ${email} has an account, we’ve let the team know. An admin will email you a link to set a new password.`;
    showPane('sent');
  });

  // ---------- bottom status pill ----------
  // "First 100 members go free · 2 / 100", with a thin bar that fills as people join
  function loadStats() {
    fetch('/api/stats').then((r) => r.json()).then(({ members, freeSpots }) => {
      const total = freeSpots || 100;
      const taken = Math.min(members, total);
      $('#live-text').textContent = taken >= total
        ? `All ${total} free spots are taken`
        : `First ${total} members go free`;
      $('#live-count').textContent = `${taken} / ${total}`;
      $('#live-bar').style.setProperty('--fill', `${Math.max(taken / total, taken ? 0.02 : 0) * 100}%`);
      $('#live').setAttribute('aria-label', `${taken} of ${total} free spots taken`);
      $('#live').hidden = false;
    }).catch(() => {});
  }

  // ---------- start ----------
  fetch('/api/me').then((r) => r.json()).then(({ user }) => {
    setSignedIn(user || null);
    const params = new URLSearchParams(location.search);
    if (!user && params.has('login')) openDialog('login');
    else if (!user && params.has('join')) openDialog('signup'); // "Join the club" on the About page
    else if (!user && params.has('forgot')) openDialog('forgot'); // "Get a new link" on an expired reset page
  }).catch(() => setSignedIn(null));
})();
