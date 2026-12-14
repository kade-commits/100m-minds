// Set a new password from a one-time reset link.
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const card = $('#reset-card');
  const token = new URLSearchParams(location.search).get('token') || '';

  function show(name) {
    for (const pane of document.querySelectorAll('.reset-pane')) pane.hidden = pane.id !== `pane-${name}`;
    $(`#pane-${name} input:not([hidden]), #pane-${name} .btn`)?.focus();
  }
  show(card.dataset.state === 'valid' && token ? 'new' : 'expired');

  // Show / hide password
  for (const btn of document.querySelectorAll('[data-toggle-password]')) {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      btn.style.color = showing ? '' : 'var(--accent)';
    });
  }

  const input = $('#rp-password');
  const fieldError = $('#rp-password-err');
  const formError = $('#rp-error');
  const submit = $('#rp-submit');
  const setError = (msg) => {
    fieldError.textContent = msg || '';
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  };
  input.addEventListener('input', () => setError(''));

  function busy(isBusy) {
    submit.disabled = isBusy;
    submit.innerHTML = isBusy
      ? '<span class="spinner" aria-hidden="true"></span><span>Saving…</span>'
      : '<span class="roll"><span data-text="Save new password">Save new password</span></span>';
  }

  $('#reset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    formError.textContent = '';
    const password = input.value;
    if (password.length < 8) { setError('Use at least 8 characters.'); input.focus(); return; }

    busy(true);
    let res, data;
    try {
      res = await fetch('/api/password/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password })
      });
      data = await res.json().catch(() => ({}));
    } catch {
      busy(false);
      formError.textContent = 'Can’t reach the server. Check your connection and try again.';
      return;
    }
    if (res.ok) {
      show('done');
      setTimeout(() => { location.href = data.next || '/home'; }, 1400);
      return;
    }
    busy(false);
    if (data.expired) return show('expired');
    if (data.errors?.password) { setError(data.errors.password); input.focus(); return; }
    formError.textContent = data.error || 'Something went wrong. Try again.';
  });
})();
