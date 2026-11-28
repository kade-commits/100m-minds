// Forum: posts members upvote and discuss, with threaded replies, likes, photos and short videos.
// Runs inside the members' app and uses what chat.js shares on window.MindsApp.
(() => {
  'use strict';
  const A = window.MindsApp;
  if (!A) return;
  const { socket, state, esc, member, levelInfo, renderText, fmtSize, toast, confirmAction, openUserCard, openLightbox, showSection } = A;
  const $ = (s, root = document) => root.querySelector(s);
  const limits = () => state.config.forum;

  const view = $('.view-forum');
  const listView = $('#forum-list-view');
  const postView = $('#post-view');
  const postList = $('#post-list');
  const MAX_DEPTH = 4; // replies deeper than this line up under their parent instead of indenting further

  const route = { postId: null };
  let sort = 'hot';
  let posts = [];
  let current = null;          // { post, comments: Map<id, comment> }
  let listScroll = 0;
  let openedFromList = false;
  let seq = 0;

  // ---------------------------------------------------------------- icons
  const ICON = {
    up: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>',
    comment: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 12a8 8 0 0 1-11.7 7.1L3.5 20.5l1.4-5.1A8 8 0 1 1 20.5 12Z"/></svg>',
    heart: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.2-9.3C1.6 7.8 3.9 4.5 7.3 4.5c2 0 3.5 1.1 4.7 2.7 1.2-1.6 2.7-2.7 4.7-2.7 3.4 0 5.7 3.3 4.5 6.7-1.7 4.7-9.2 9.3-9.2 9.3Z"/></svg>',
    reply: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
    trash: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
    link: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/></svg>',
    attach: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="m3.5 15 5-5 4 4 3-3 5 5"/><circle cx="15.5" cy="9" r="1.4"/></svg>',
    play: '<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
    close: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>'
  };

  // ---------------------------------------------------------------- helpers
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const fullDate = (ts) => new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  function ago(ts) {
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
    return new Date(ts).toLocaleDateString([], { day: 'numeric', month: 'short', year: new Date(ts).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }
  const timeHtml = (ts) => `<time datetime="${new Date(ts).toISOString()}" title="${esc(fullDate(ts))}">${ago(ts)}</time>`;
  const isFriend = (id) => Boolean(id) && state.friends.friends.has(id);
  const friendChip = (id) => (isFriend(id) ? '<span class="friend-chip mono">Friend</span>' : '');
  const levelIcon = (lvlId) => { const l = levelInfo(lvlId); return l ? `<span class="lvl-icon" title="${esc(l.label)}">${esc(l.icon)}</span>` : ''; };

  function byline(userId, ts, extra = '') {
    const by = member(userId);
    return `<button class="f-by" type="button" data-user="${esc(by.id || '')}">
        <img class="avatar" src="${esc(by.avatar)}" alt="" width="22" height="22"><strong>${esc(by.username)}</strong></button>
      ${A.adminTag(by)}${levelIcon(by.level)}${friendChip(by.id)}${extra}<span class="f-dot" aria-hidden="true">·</span>${timeHtml(ts)}`;
  }

  // All of a post's or comment's photos and videos.
  function mediaHtml(list) {
    if (!list?.length) return '';
    const items = list.map((a) => (a.kind === 'video'
      ? `<div class="fm-video"><video src="${esc(a.url)}" controls preload="metadata" playsinline></video></div>`
      : `<button class="fm-img" type="button" data-full="${esc(a.url)}" aria-label="Open photo"><img src="${esc(a.url)}" alt="${esc(a.name)}" loading="lazy"></button>`)).join('');
    return `<div class="f-media${list.length === 1 ? ' one' : ''}">${items}</div>`;
  }

  // The first photo or video, small, on a post in the list.
  function previewHtml(list) {
    if (!list?.length) return '';
    const a = list[0];
    const more = list.length > 1 ? `<span class="fp-more mono">+${list.length - 1}</span>` : '';
    return a.kind === 'video'
      ? `<div class="f-preview is-video"><video src="${esc(a.url)}#t=0.1" muted preload="metadata" playsinline></video><span class="fp-play">${ICON.play}</span>${more}</div>`
      : `<div class="f-preview"><img src="${esc(a.url)}" alt="" loading="lazy">${more}</div>`;
  }

  function voteButton(p, big) {
    return `<button class="vote f-vote${big ? ' big' : ''}" type="button" data-vote-post="${p.id}" aria-pressed="${p.voted}"
        aria-label="${p.voted ? 'Remove your upvote' : 'Upvote'} (${plural(p.votes, 'vote')})">${ICON.up}<span class="vote-count">${p.votes}</span></button>`;
  }

  // ---------------------------------------------------------------- attachments (shared by posts, comments, replies)
  function videoLength(url) {
    return new Promise((resolve) => {
      const v = document.createElement('video');
      let done = false;
      const finish = (d) => { if (done) return; done = true; v.removeAttribute('src'); v.load(); resolve(d); };
      v.preload = 'metadata';
      v.muted = true;
      v.onloadedmetadata = () => finish(Number.isFinite(v.duration) ? v.duration : null);
      v.onerror = () => finish(null); // e.g. a format this browser can't play: the server still checks it
      setTimeout(() => finish(null), 8000);
      v.src = url;
    });
  }

  function createAttachments(host, onError) {
    const items = [];
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    input.accept = [...A.IMAGE_TYPES, ...A.VIDEO_TYPES].join(',');
    const chips = document.createElement('div');
    chips.className = 'pending f-pending';
    chips.hidden = true;
    host.append(input, chips);

    function render() {
      chips.hidden = items.length === 0;
      chips.replaceChildren(...items.map((it) => {
        const chip = document.createElement('div');
        chip.className = 'chip';
        chip.dataset.key = it.key;
        chip.innerHTML = `${it.kind === 'image'
          ? `<img class="chip-thumb" src="${it.url}" alt="">`
          : `<video class="chip-thumb" src="${it.url}#t=0.1" muted preload="metadata"></video>`}
          <div class="chip-name" title="${esc(it.file.name)}">${it.kind === 'video' && it.duration ? `${Math.round(it.duration)}s · ` : ''}${fmtSize(it.file.size)}</div>
          <span class="chip-progress"></span>
          <button type="button" class="chip-remove" aria-label="Remove ${esc(it.file.name)}">${ICON.close}</button>`;
        return chip;
      }));
    }

    chips.addEventListener('click', (e) => {
      const btn = e.target.closest('.chip-remove');
      if (!btn) return;
      const i = items.findIndex((it) => it.key === btn.closest('.chip').dataset.key);
      if (i >= 0) { URL.revokeObjectURL(items[i].url); items.splice(i, 1); }
      render();
    });

    async function add(fileList) {
      const L = limits();
      for (const file of [...fileList]) {
        const kind = A.IMAGE_TYPES.includes(file.type) ? 'image' : A.VIDEO_TYPES.includes(file.type) ? 'video' : null;
        if (!kind) { onError(`${file.name || 'That file'}: only photos and videos.`); continue; }
        const max = kind === 'video' ? state.config.maxVideoBytes : state.config.maxUploadBytes;
        if (file.size > max) { onError(`${file.name} is over ${fmtSize(max)}.`); continue; }
        if (items.length >= L.maxAttachments) { onError(`Up to ${L.maxAttachments} photos or videos at a time.`); break; }
        const url = URL.createObjectURL(file);
        let duration = null;
        if (kind === 'video') {
          duration = await videoLength(url);
          if (duration && duration > L.maxVideoSeconds + 0.5) {
            URL.revokeObjectURL(url);
            onError(`Videos can be up to ${L.maxVideoSeconds} seconds. That one is ${Math.round(duration)} seconds. Trim it and try again.`);
            continue;
          }
        }
        items.push({ key: `${Date.now()}-${Math.random().toString(36).slice(2)}`, file, kind, url, duration, uploadId: null });
      }
      render();
    }
    input.addEventListener('change', () => { add(input.files); input.value = ''; });

    function upload() {
      const todo = items.filter((it) => !it.uploadId);
      if (!todo.length) return Promise.resolve(items.map((it) => it.uploadId));
      return new Promise((resolve, reject) => {
        const form = new FormData();
        todo.forEach((it) => form.append('files', it.file, it.file.name || it.kind));
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/upload');
        xhr.upload.onprogress = (e) => {
          if (!e.lengthComputable) return;
          const pct = `${Math.round((e.loaded / e.total) * 100)}%`;
          todo.forEach((it) => chips.querySelector(`[data-key="${it.key}"] .chip-progress`)?.style.setProperty('--p', pct));
        };
        xhr.onload = () => {
          let data = {};
          try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
          if (xhr.status >= 200 && xhr.status < 300 && Array.isArray(data.files)) {
            data.files.forEach((f, i) => { todo[i].uploadId = f.id; });
            resolve(items.map((it) => it.uploadId));
          } else reject(new Error(data.error || 'Upload failed. Try again.'));
        };
        xhr.onerror = () => reject(new Error('Upload failed. Check your connection.'));
        xhr.send(form);
      });
    }

    function clear() {
      items.forEach((it) => URL.revokeObjectURL(it.url));
      items.length = 0;
      render();
    }

    return { pick: () => input.click(), add, upload, clear, get count() { return items.length; } };
  }

  // A text box with an attach button: the comment box, and every reply box.
  function createComposer({ placeholder, submitLabel, onSubmit, onCancel }) {
    const form = document.createElement('form');
    form.className = 'f-composer';
    form.noValidate = true;
    form.innerHTML = `<textarea class="f-text" rows="2" maxlength="${limits().maxComment}" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}"></textarea>
      <div class="f-attach-host"></div>
      <div class="f-row">
        <button type="button" class="icon-btn f-attach" aria-label="Attach a photo or video" title="Photos, or videos up to ${limits().maxVideoSeconds} seconds">${ICON.attach}</button>
        <span class="f-hint mono">Photos · videos ≤ ${limits().maxVideoSeconds}s</span>
        <p class="f-error" role="alert"></p>
        ${onCancel ? '<button type="button" class="btn btn-ghost f-cancel">Cancel</button>' : ''}
        <button type="submit" class="btn btn-primary f-submit">${esc(submitLabel)}</button>
      </div>`;
    const text = form.querySelector('.f-text');
    const error = form.querySelector('.f-error');
    const submit = form.querySelector('.f-submit');
    const showError = (msg) => { error.textContent = msg; };
    const files = createAttachments(form.querySelector('.f-attach-host'), showError);

    const grow = () => { text.style.height = 'auto'; text.style.height = `${Math.min(text.scrollHeight, 320)}px`; };
    text.addEventListener('input', () => { grow(); error.textContent = ''; });
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); }
      if (e.key === 'Escape' && onCancel) { e.preventDefault(); onCancel(); }
    });
    text.addEventListener('paste', (e) => {
      const pasted = [...(e.clipboardData?.files || [])];
      if (pasted.length) { e.preventDefault(); files.add(pasted); }
    });
    form.querySelector('.f-attach').addEventListener('click', () => { error.textContent = ''; files.pick(); });
    form.querySelector('.f-cancel')?.addEventListener('click', () => onCancel());

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = text.value.trim();
      if (!body && !files.count) { showError('Write something or attach a photo or video.'); text.focus(); return; }
      submit.disabled = true;
      error.textContent = '';
      try {
        const uploadIds = files.count ? await files.upload() : [];
        const res = await onSubmit({ body, uploadIds });
        if (res?.error) { showError(res.error); return; }
        text.value = '';
        grow();
        files.clear();
      } catch (err) {
        showError(err.message || 'Something went wrong. Try again.');
      } finally {
        submit.disabled = false;
      }
    });

    return { el: form, focus: () => text.focus() };
  }

  const emit = (event, payload) => new Promise((resolve) => {
    socket.timeout(15000).emit(event, payload, (err, res) => resolve(err ? { error: 'Couldn’t reach the server. Check your connection.' } : (res || {})));
  });

  // ---------------------------------------------------------------- post list
  function postCardHtml(p) {
    const excerpt = p.body ? `<p class="post-excerpt">${esc(p.body.length > 400 ? `${p.body.slice(0, 400)}…` : p.body)}</p>` : '';
    return `<li class="post-card" data-post="${p.id}">
      ${voteButton(p)}
      <div class="post-main">
        <div class="f-meta">${byline(p.userId, p.createdAt)}</div>
        <a class="post-title" href="/forum/${p.id}" data-open-post="${p.id}">${esc(p.title)}</a>
        ${excerpt}${previewHtml(p.attachments)}
        <div class="post-foot">
          <a class="f-pill" href="/forum/${p.id}" data-open-post="${p.id}">${ICON.comment}<span class="post-comment-count">${plural(p.comments, 'comment')}</span></a>
        </div>
      </div>
    </li>`;
  }

  function renderList() {
    postList.innerHTML = posts.map(postCardHtml).join('');
    $('#forum-empty').hidden = posts.length > 0;
  }

  function loadList() {
    const mine = ++seq;
    const sortNow = sort;
    socket.emit('forum:list', { sort: sortNow }, (res) => {
      if (mine !== seq || sortNow !== sort || !res?.posts) return;
      posts = res.posts;
      renderList();
      if (openedFromList) { view.scrollTop = listScroll; openedFromList = false; }
    });
  }

  function setSort(next) {
    sort = next;
    for (const b of document.querySelectorAll('[data-forum-sort]')) b.setAttribute('aria-selected', String(b.dataset.forumSort === sort));
    loadList();
  }
  for (const b of document.querySelectorAll('[data-forum-sort]')) b.addEventListener('click', () => setSort(b.dataset.forumSort));

  function openPost(id) {
    if (!route.postId) { listScroll = view.scrollTop; openedFromList = true; }
    route.postId = Number(id);
    showSection('forum');
  }

  postList.addEventListener('click', (e) => {
    const vote = e.target.closest('[data-vote-post]');
    if (vote) { votePost(vote.dataset.votePost); return; }
    const user = e.target.closest('[data-user]');
    if (user?.dataset.user) { openUserCard(user.dataset.user, user); return; }
    const link = e.target.closest('[data-open-post]');
    if (link) {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return; // let new-tab clicks through
      e.preventDefault();
      openPost(link.dataset.openPost);
      return;
    }
    if (e.target.closest('a, button, video, input, textarea')) return;
    const card = e.target.closest('[data-post]');
    if (card) openPost(card.dataset.post);
  });

  function votePost(id) {
    socket.emit('forum:vote', { id: Number(id) }, (res) => res?.error && toast(res.error));
  }

  // ---------------------------------------------------------------- one post
  const postFull = $('#post-full');
  const commentsEl = $('#comments');
  const commentBox = $('#comment-box');
  let commentComposer = null;

  function postFullHtml(p) {
    const mine = p.userId === state.me.id;
    return `<div class="pf-wrap">
      <div class="pf-vote-side">${voteButton(p, true)}</div>
      <div class="pf-main">
        <div class="f-meta">${byline(p.userId, p.createdAt)}</div>
        <h1 class="pf-title">${esc(p.title)}</h1>
        ${p.body ? `<div class="pf-body">${renderText(p.body)}</div>` : ''}
        ${mediaHtml(p.attachments)}
        <div class="post-foot">
          <span class="pf-vote-inline">${voteButton(p, true)}</span>
          <span class="f-pill static">${ICON.comment}<span class="post-comment-count">${plural(p.comments, 'comment')}</span></span>
          <button class="f-pill" type="button" data-copy-link>${ICON.link}<span>Copy link</span></button>
          ${mine ? `<button class="f-pill danger" type="button" data-delete-post="${p.id}">${ICON.trash}<span>Delete</span></button>` : ''}
        </div>
      </div>
    </div>`;
  }

  function commentHtml(c) {
    const mine = c.userId && c.userId === state.me.id;
    const by = member(c.userId);
    const op = c.userId && current && c.userId === current.post.userId ? '<span class="op-chip mono" title="Wrote the post">OP</span>' : '';
    const parent = c.parentId ? current?.comments.get(c.parentId) : null;
    const flattened = parent && depthOf(parent) >= MAX_DEPTH;
    const replyTo = flattened && parent.userId ? `<span class="c-replyto">replying to <button type="button" data-user="${esc(parent.userId)}">@${esc(member(parent.userId).username)}</button></span>` : '';
    const head = c.deleted
      ? '<span class="c-avatar c-avatar-gone" aria-hidden="true"></span>'
      : `<button class="c-avatar" type="button" data-user="${esc(by.id || '')}" aria-label="${esc(by.username)}"><img class="avatar" src="${esc(by.avatar)}" alt="" width="32" height="32"></button>`;
    const body = c.deleted
      ? `<div class="c-meta"><span class="c-gone">Comment deleted</span><span class="f-dot" aria-hidden="true">·</span>${timeHtml(c.createdAt)}</div>`
      : `<div class="c-meta">${byline(c.userId, c.createdAt, op)}</div>
         ${replyTo}
         ${c.body ? `<div class="c-text">${renderText(c.body)}</div>` : ''}
         ${mediaHtml(c.attachments)}
         <div class="c-actions">
           <button class="c-btn c-like" type="button" data-like="${c.id}" aria-pressed="${c.liked}" aria-label="${c.liked ? 'Unlike' : 'Like'} (${plural(c.likes, 'like')})">${ICON.heart}<span class="c-like-count">${c.likes || ''}</span></button>
           <button class="c-btn" type="button" data-reply="${c.id}">${ICON.reply}<span>Reply</span></button>
           ${mine ? `<button class="c-btn c-del" type="button" data-delete-comment="${c.id}">${ICON.trash}<span>Delete</span></button>` : ''}
         </div>`;
    return `${head}<div class="c-main">${body}<div class="c-reply-box"></div></div>`;
  }

  function depthOf(c) {
    let d = 0;
    let p = c;
    while (p?.parentId && d < 50) { p = current.comments.get(p.parentId); d++; }
    return d;
  }

  function commentNode(c) {
    const li = document.createElement('li');
    li.className = `comment${c.deleted ? ' deleted' : ''}`;
    li.dataset.comment = c.id;
    li.innerHTML = `<div class="c-row">${commentHtml(c)}</div><ol class="c-children"></ol>`;
    return li;
  }

  // Where a comment goes: under its parent, or beside it once the thread is deep.
  function containerFor(c) {
    if (!c.parentId) return commentsEl;
    const parent = current.comments.get(c.parentId);
    const parentEl = commentsEl.querySelector(`[data-comment="${c.parentId}"]`);
    if (!parent || !parentEl) return commentsEl;
    return depthOf(parent) >= MAX_DEPTH ? parentEl.parentElement : parentEl.querySelector(':scope > .c-children');
  }

  function renderComments() {
    commentsEl.innerHTML = '';
    const all = [...current.comments.values()];
    // Top-level comments: most liked first; replies in the order they were written.
    const top = all.filter((c) => !c.parentId).sort((a, b) => (b.likes - a.likes) || (a.id - b.id));
    const replies = all.filter((c) => c.parentId).sort((a, b) => a.id - b.id);
    for (const c of top) commentsEl.appendChild(commentNode(c));
    for (const c of replies) containerFor(c).appendChild(commentNode(c));
    renderCommentsHead();
  }

  function renderCommentsHead() {
    const n = current ? current.post.comments : 0;
    $('#comments-head').textContent = n ? plural(n, 'comment') : 'No comments yet. Start the conversation.';
  }

  function insertComment(c, { flash } = {}) {
    if (!current || c.postId !== current.post.id || current.comments.has(c.id)) return;
    current.comments.set(c.id, c);
    const node = commentNode(c);
    containerFor(c).appendChild(node);
    if (flash) { node.classList.add('enter'); }
  }

  function updateCountsEverywhere(id, count) {
    const p = posts.find((x) => x.id === id);
    if (p) p.comments = count;
    if (current?.post.id === id) current.post.comments = count;
    for (const el of document.querySelectorAll(`[data-post="${id}"] .post-comment-count`)) el.textContent = plural(count, 'comment');
    if (current?.post.id === id) {
      postFull.querySelector('.post-comment-count').textContent = plural(count, 'comment');
      renderCommentsHead();
    }
  }

  function showPostMissing() {
    postFull.innerHTML = '<div class="forum-empty"><div class="forum-empty-icon" aria-hidden="true">?</div><p>This post was deleted or doesn’t exist.</p></div>';
    commentBox.hidden = true;
    commentsEl.innerHTML = '';
    $('#comments-head').textContent = '';
  }

  function loadPost(id) {
    const mine = ++seq;
    current = null;
    postFull.innerHTML = '<div class="forum-loading"><span class="spinner"></span></div>';
    commentsEl.innerHTML = '';
    $('#comments-head').textContent = '';
    commentBox.hidden = true;
    socket.emit('forum:get', { id }, (res) => {
      if (mine !== seq) return;
      if (!res?.post) { showPostMissing(); return; }
      current = { post: res.post, comments: new Map(res.comments.map((c) => [c.id, c])) };
      A.updateTitle();
      postFull.innerHTML = postFullHtml(res.post);
      commentBox.hidden = false;
      if (!commentComposer) {
        commentComposer = createComposer({
          placeholder: 'Add a comment',
          submitLabel: 'Comment',
          onSubmit: ({ body, uploadIds }) => sendComment(null, body, uploadIds)
        });
        commentBox.appendChild(commentComposer.el);
      }
      renderComments();
    });
  }

  async function sendComment(parentId, body, uploadIds) {
    if (!current) return { error: 'That post was deleted.' };
    const res = await emit('forum:comment', { postId: current.post.id, parentId, body, uploadIds });
    if (res.error) return res;
    insertComment(res.comment, { flash: true });
    return res;
  }

  function openReply(commentId) {
    const li = commentsEl.querySelector(`[data-comment="${commentId}"]`);
    const box = li?.querySelector(':scope > .c-row .c-reply-box');
    if (!box) return;
    if (box.firstChild) { box.querySelector('textarea')?.focus(); return; }
    const c = current.comments.get(Number(commentId));
    const composer = createComposer({
      placeholder: `Reply to ${member(c.userId).username}`,
      submitLabel: 'Reply',
      onCancel: () => box.replaceChildren(),
      onSubmit: async ({ body, uploadIds }) => {
        const res = await sendComment(c.id, body, uploadIds);
        if (!res.error) box.replaceChildren();
        return res;
      }
    });
    box.appendChild(composer.el);
    composer.focus();
  }

  postView.addEventListener('click', async (e) => {
    const t = e.target;
    const vote = t.closest('[data-vote-post]');
    if (vote) { votePost(vote.dataset.votePost); return; }
    const user = t.closest('[data-user]');
    if (user?.dataset.user) { openUserCard(user.dataset.user, user); return; }
    const img = t.closest('[data-full]');
    if (img) { openLightbox(img.dataset.full, img.querySelector('img')?.alt); return; }
    const like = t.closest('[data-like]');
    if (like) { socket.emit('forum:comment:like', { id: Number(like.dataset.like) }, (res) => res?.error && toast(res.error)); return; }
    const reply = t.closest('[data-reply]');
    if (reply) { openReply(reply.dataset.reply); return; }
    const delC = t.closest('[data-delete-comment]');
    if (delC) {
      const ok = await confirmAction('Delete your comment?', 'Replies to it stay, under “Comment deleted”. This can’t be undone.', 'Delete');
      if (ok) socket.emit('forum:comment:delete', { id: Number(delC.dataset.deleteComment) }, (res) => res?.error && toast(res.error));
      return;
    }
    const delP = t.closest('[data-delete-post]');
    if (delP) {
      const ok = await confirmAction('Delete your post?', 'Its comments and votes go with it. This can’t be undone.', 'Delete');
      if (!ok) return;
      const res = await emit('forum:delete', { id: Number(delP.dataset.deletePost) });
      if (res.error) toast(res.error);
      else { toast('Post deleted.'); backToList(); }
      return;
    }
    if (t.closest('[data-copy-link]')) {
      const link = `${location.origin}/forum/${current?.post.id}`;
      try { await navigator.clipboard.writeText(link); toast('Link copied. Members can open it after logging in.'); } catch { toast(link); }
    }
  });

  function backToList() {
    if (openedFromList && history.state?.forumPost) { history.back(); return; }
    route.postId = null;
    showSection('forum');
  }
  $('#post-back').addEventListener('click', backToList);

  // ---------------------------------------------------------------- new post
  const postDialog = $('#post-dialog');
  const postTitle = $('#post-title');
  const postBody = $('#post-body');
  const postError = $('#post-error');
  const postFiles = createAttachments($('#post-attach'), (msg) => { postError.textContent = msg; });
  const attachRow = document.createElement('div');
  attachRow.className = 'f-row post-attach-row';
  attachRow.innerHTML = `<button type="button" class="btn btn-ghost f-attach-wide">${ICON.attach}<span>Add photos or a video</span></button>
    <span class="f-hint mono">Up to ${4} · videos ≤ 60s</span>`;
  $('#post-attach').prepend(attachRow);
  attachRow.querySelector('button').addEventListener('click', () => { postError.textContent = ''; postFiles.pick(); });

  function openPostDialog() {
    $('#post-form').reset();
    $('#post-title-count').textContent = '0';
    postError.textContent = '';
    postFiles.clear();
    attachRow.querySelector('.f-hint').textContent = `Up to ${limits().maxAttachments} · videos ≤ ${limits().maxVideoSeconds}s`;
    postDialog.showModal();
    postTitle.focus();
  }
  $('#new-post-btn').addEventListener('click', openPostDialog);
  $('#forum-ask').addEventListener('click', openPostDialog);
  $('#post-dialog-close').addEventListener('click', () => postDialog.close());
  $('#post-cancel').addEventListener('click', () => postDialog.close());
  postTitle.addEventListener('input', () => { $('#post-title-count').textContent = postTitle.value.length; postError.textContent = ''; });
  postBody.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#post-form').requestSubmit(); }
  });
  postBody.addEventListener('paste', (e) => {
    const pasted = [...(e.clipboardData?.files || [])];
    if (pasted.length) { e.preventDefault(); postFiles.add(pasted); }
  });

  $('#post-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = postTitle.value.replace(/\s+/g, ' ').trim();
    if (title.length < 3) { postError.textContent = 'Give your post a title.'; postTitle.focus(); return; }
    const btn = $('#post-submit');
    btn.disabled = true;
    postError.textContent = '';
    try {
      const uploadIds = postFiles.count ? await postFiles.upload() : [];
      const res = await emit('forum:post', { title, body: postBody.value, uploadIds });
      if (res.error) { postError.textContent = res.error; return; }
      postFiles.clear();
      postDialog.close();
      if (!posts.some((p) => p.id === res.post.id)) posts.unshift(res.post);
      openPost(res.post.id);
    } catch (err) {
      postError.textContent = err.message || 'Couldn’t post that. Try again.';
    } finally {
      btn.disabled = false;
    }
  });

  // ---------------------------------------------------------------- live updates
  const forumDot = $('#forum-dot');
  const inForum = () => state.section === 'forum';

  socket.on('forum:post:new', (p) => {
    if (p.userId === state.me.id) p.voted = true;
    if (!inForum() && p.userId !== state.me.id) forumDot.hidden = false;
    if (sort !== 'new' || posts.some((x) => x.id === p.id)) return;
    posts.unshift(p);
    if (inForum() && !route.postId) {
      postList.insertAdjacentHTML('afterbegin', postCardHtml(p));
      postList.firstElementChild.classList.add('enter');
      $('#forum-empty').hidden = true;
    }
  });

  socket.on('forum:post:votes', ({ id, votes, userId, voted }) => {
    const targets = [posts.find((x) => x.id === id), current?.post.id === id ? current.post : null].filter(Boolean);
    for (const p of new Set(targets)) {
      p.votes = votes;
      if (userId === state.me.id) p.voted = voted;
    }
    const mineNow = userId === state.me.id ? voted : null;
    for (const btn of document.querySelectorAll(`[data-vote-post="${id}"]`)) {
      btn.querySelector('.vote-count').textContent = votes;
      const pressed = mineNow ?? btn.getAttribute('aria-pressed') === 'true';
      btn.setAttribute('aria-pressed', String(pressed));
      btn.setAttribute('aria-label', `${pressed ? 'Remove your upvote' : 'Upvote'} (${plural(votes, 'vote')})`);
      btn.classList.remove('bump');
      void btn.offsetWidth;
      btn.classList.add('bump');
    }
  });

  socket.on('forum:post:deleted', ({ id }) => {
    posts = posts.filter((p) => p.id !== id);
    postList.querySelector(`[data-post="${id}"]`)?.remove();
    $('#forum-empty').hidden = posts.length > 0 || Boolean(route.postId);
    if (current?.post.id === id) { current = null; showPostMissing(); }
  });

  socket.on('forum:post:comments', ({ id, comments }) => updateCountsEverywhere(id, comments));

  socket.on('forum:comment:new', (c) => {
    if (c.userId === state.me.id) return; // yours was added when you sent it
    insertComment(c, { flash: true });
  });

  socket.on('forum:comment:likes', ({ id, postId, likes, userId, liked }) => {
    if (current?.post.id !== postId) return;
    const c = current.comments.get(id);
    if (!c) return;
    c.likes = likes;
    if (userId === state.me.id) c.liked = liked;
    const btn = commentsEl.querySelector(`[data-like="${id}"]`);
    if (!btn) return;
    btn.querySelector('.c-like-count').textContent = likes || '';
    btn.setAttribute('aria-pressed', String(c.liked));
    btn.setAttribute('aria-label', `${c.liked ? 'Unlike' : 'Like'} (${plural(likes, 'like')})`);
    btn.classList.remove('bump');
    void btn.offsetWidth;
    btn.classList.add('bump');
  });

  socket.on('forum:comment:deleted', ({ id, postId }) => {
    if (current?.post.id !== postId) return;
    const c = current.comments.get(id);
    if (!c) return;
    Object.assign(c, { deleted: true, body: '', attachments: [], userId: null });
    const row = commentsEl.querySelector(`[data-comment="${id}"] > .c-row`);
    if (row) {
      row.innerHTML = commentHtml(c);
      row.parentElement.classList.add('deleted');
    }
  });

  // ---------------------------------------------------------------- section hooks
  function render() {
    $('#forum-ask-avatar').src = state.me.avatar;
    if (route.postId) {
      listView.hidden = true;
      postView.hidden = false;
      view.scrollTop = 0;
      loadPost(route.postId);
    } else {
      postView.hidden = true;
      listView.hidden = false;
      current = null;
      loadList();
    }
  }

  const postFromUrl = () => {
    const m = location.pathname.match(/^\/forum\/(\d+)/);
    return m ? Number(m[1]) : null;
  };

  A.hooks.forum = {
    url: () => (route.postId ? `/forum/${route.postId}` : '/forum'),
    title: () => (route.postId && current ? current.post.title : 'Forum'),
    reset: () => { route.postId = null; openedFromList = false; },
    show: ({ fromUrl }) => {
      if (fromUrl) route.postId = postFromUrl();
      forumDot.hidden = true;
      render();
      // Mark post pages in history so "← Forum" can step back to the list where you were.
      if (route.postId) queueMicrotask(() => history.replaceState({ ...(history.state || {}), forumPost: route.postId }, '', location.href));
    },
    friendsChanged: () => {
      if (!inForum()) return;
      if (route.postId && current) {
        postFull.innerHTML = postFullHtml(current.post);
        renderComments();
      } else renderList();
    }
  };
})();
