(() => {
  'use strict';

  // ======================================================================
  // Setup
  // ======================================================================
  const $ = (s, root = document) => root.querySelector(s);
  const app = $('#app');
  const els = {
    scroller: $('#scroller'), messages: $('#messages'), welcome: $('#room-welcome'), loader: $('#history-loader'),
    input: $('#message-input'), composer: $('#composer'), send: $('#send-btn'), pending: $('#pending'),
    fileInput: $('#file-input'), typing: $('#typing'), newPill: $('#new-pill'), conn: $('#conn-banner'),
    picker: $('#emoji-picker'), userCard: $('#user-card'), toast: $('#toast'), scrim: $('#scrim'),
    dropdown: $('#profile-dropdown'), profileBtn: $('#profile-btn'), drop: $('#drop-overlay')
  };

  const QUICK_REACTIONS = ['🔥', '💯', '😂', '👀'];
  const GROUP_WINDOW = 7 * 60 * 1000;
  const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
  const narrow = matchMedia('(max-width: 1100px)');

  const state = {
    me: null,
    config: null,
    members: new Map(),
    byName: new Map(),
    online: new Set(),
    room: null,
    messages: [],
    hasMore: false,
    loadingOlder: null,
    stick: true,
    unread: 0,
    unreadRooms: new Set(),
    pending: [],
    sending: false,
    typing: new Map(),
    lastTypingSent: 0,
    panel: narrow.matches ? 'none' : 'members',
    section: 'home',          // home | chat | messages | learn
    lastChatRoom: null,
    lastDm: null,
    dms: new Map(),           // dm room -> { room, with, last, unread }
    blocked: new Set(),       // member ids I've blocked
    chatUnseen: false,        // new messages in Chat while I'm elsewhere
    greetedAs: null,          // 'new' | 'back', decided on first connect
    started: false,
    quotes: [],
    quoteSort: 'new',         // new | top
    quotesUnseen: false,      // someone posted a quote while I was elsewhere
    friends: { friends: new Set(), incoming: new Set(), outgoing: new Set() }
  };
  // Other parts of the app (forum.js) plug in here.
  const hooks = {};

  const socket = io({ transports: ['websocket', 'polling'] });

  // ======================================================================
  // Helpers
  // ======================================================================
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

  const UNKNOWN = { id: null, username: 'former-member', avatar: '/avatars/avatar-01.svg', level: null };
  const member = (id) => state.members.get(id) || UNKNOWN;
  // Private conversations are rooms named 'dm:<id>:<id>' (ids sorted).
  const isDm = (room) => typeof room === 'string' && room.startsWith('dm:');
  const dmRoomFor = (a, b) => `dm:${[a, b].sort().join(':')}`;
  const dmOther = (room) => { const [a, b] = room.slice(3).split(':'); return a === state.me.id ? b : a; };
  function roomInfo(id) {
    if (isDm(id)) {
      const other = member(dmOther(id));
      return { id, dm: true, other, name: other.username, topic: '' };
    }
    return state.config.rooms.find((r) => r.id === id);
  }
  // Is the message area (room or conversation) what's on screen right now?
  const roomVisible = () => state.section === 'chat' || (state.section === 'messages' && isDm(state.room));
  const levelInfo = (id) => state.config.levels.find((l) => l.id === id);
  const levelText = (id) => { const l = levelInfo(id); return l ? `${l.icon} ${l.label}` : ''; };
  const levelTag = (id) => { const l = levelInfo(id); return l ? `<span class="level-tag" title="${esc(l.hint)}">${esc(l.icon)} ${esc(l.label)}</span>` : ''; };
  const adminTag = (u) => (u?.isAdmin ? '<span class="admin-tag" title="Runs $100M Minds">Admin</span>' : '');

  const timeFmt = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  function dayLabel(ts) {
    const diff = Math.round((startOfDay(new Date()) - startOfDay(new Date(ts))) / 864e5);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    return new Date(ts).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  }
  function stamp(ts) {
    const label = dayLabel(ts);
    if (label === 'Today' || label === 'Yesterday') return `${label} at ${timeFmt.format(ts)}`;
    return `${new Date(ts).toLocaleDateString()} ${timeFmt.format(ts)}`;
  }
  const sameDay = (a, b) => startOfDay(new Date(a)).getTime() === startOfDay(new Date(b)).getTime();
  const fmtSize = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

  let toastTimer;
  function toast(text) {
    els.toast.textContent = text;
    els.toast.hidden = false;
    els.toast.style.animation = 'none';
    void els.toast.offsetWidth;
    els.toast.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (els.toast.hidden = true), 2800);
  }

  function updateTitle() {
    let label = 'Home';
    if (state.section === 'learn') label = 'Learn';
    else if (state.section === 'quotes') label = 'Quotes';
    else if (state.section === 'ideas') label = 'Ideas';
    else if (state.section === 'forum') label = hooks.forum?.title?.() || 'Forum';
    else if (state.section === 'messages') label = isDm(state.room) && state.me ? roomInfo(state.room).name : 'Messages';
    else if (state.section === 'chat') label = state.room ? `#${state.room}` : 'Chat';
    const dmUnread = [...state.dms.values()].reduce((n, d) => n + (d.unread || 0), 0);
    const count = state.unread + dmUnread;
    document.title = `${count ? `(${count}) ` : ''}${label} · ${state.config?.appName || ''}`;
  }

  // Keep a popover inside the viewport, next to its anchor.
  function placePopover(el, anchor, side = 'above') {
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight, pad = 8;
    let left, top;
    if (side === 'above-start') {
      left = r.left;
      top = r.top - h - 10;
      if (top < pad) top = r.bottom + 10;
    } else if (side === 'beside') {
      left = r.right + 12;
      if (left + w > innerWidth - pad) left = r.left - w - 12;
      top = r.top;
    } else {
      left = r.right - w;
      top = r.top - h - 8;
      if (top < pad) top = r.bottom + 8;
    }
    left = Math.max(pad, Math.min(left, innerWidth - w - pad));
    top = Math.max(pad, Math.min(top, innerHeight - h - pad));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  // ======================================================================
  // Message text: escape, then links, **bold**, *italic*, ~~strike~~, `code`, @mentions
  // ======================================================================
  const URL_RE = /\bhttps?:\/\/[^\s<>"]+[^\s<>".,:;'!?)\]]/gi;
  const YT_RE = /(?:youtube\.com\/(?:watch\?(?:[^\s]*&)?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;
  const JUMBO_RE = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u;
  const segmenter = 'Segmenter' in Intl ? new Intl.Segmenter() : null;

  function formatPlain(s) {
    let h = esc(s);
    h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
    h = h.replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
    h = h.replace(/(^|[\s(>])@([a-zA-Z0-9_.]{3,20})/g, (all, pre, name) => {
      const m = state.byName.get(name.toLowerCase());
      return m ? `${pre}<span class="mention" data-user="${esc(m.id)}">@${esc(m.username)}</span>` : all;
    });
    return h;
  }

  function renderText(text) {
    let out = '';
    let last = 0;
    for (const m of text.matchAll(URL_RE)) {
      out += formatPlain(text.slice(last, m.index));
      out += `<a href="${esc(m[0])}" target="_blank" rel="noopener noreferrer nofollow">${esc(m[0])}</a>`;
      last = m.index + m[0].length;
    }
    return out + formatPlain(text.slice(last));
  }

  function isJumbo(text) {
    if (!text || !JUMBO_RE.test(text) || /[0-9#*]/.test(text)) return false;
    const count = segmenter ? [...segmenter.segment(text.replace(/\s/g, ''))].length : text.length / 2;
    return count <= 6;
  }

  const mentionsMe = (m) => m.text && new RegExp(`(^|[\\s(])@${state.me.username.replace(/\./g, '\\.')}(?![a-zA-Z0-9_.])`, 'i').test(m.text);

  // ======================================================================
  // Rendering messages
  // ======================================================================
  const ICON_JOIN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const ICON_TRASH = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';
  const ICON_ADD_REACTION = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 12A8.5 8.5 0 1 1 12 3.5"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01M19 3v5M16.5 5.5h5"/></svg>';

  function reactionsHtml(m) {
    return Object.entries(m.reactions || {}).map(([emoji, users]) => {
      const mine = users.includes(state.me.id);
      const who = users.map((id) => member(id).username).slice(0, 6).join(', ') + (users.length > 6 ? ` and ${users.length - 6} more` : '');
      return `<button class="reaction${mine ? ' mine' : ''}" data-emoji="${esc(emoji)}" aria-pressed="${mine}" title="${esc(who)}"><span>${esc(emoji)}</span><span class="count">${users.length}</span></button>`;
    }).join('');
  }

  function attachmentsHtml(m) {
    const list = m.attachments || [];
    if (!list.length) return '';
    const items = list.map((a) => (a.kind === 'video'
      ? `<div class="att-video"><video src="${esc(a.url)}" controls preload="metadata" playsinline></video></div>`
      : `<img src="${esc(a.url)}" alt="${esc(a.name)}" loading="lazy" data-full="${esc(a.url)}">`)).join('');
    return `<div class="att-grid${list.length === 1 ? ' one' : ''}">${items}</div>`;
  }

  function youtubeHtml(text) {
    const m = text && text.match(YT_RE);
    if (!m) return '';
    return `<button class="yt" data-yt="${esc(m[1])}" aria-label="Play YouTube video"><img src="https://i.ytimg.com/vi/${esc(m[1])}/hqdefault.jpg" alt="" loading="lazy"><span class="play"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg></span></button>`;
  }

  function actionsHtml(m) {
    const quick = QUICK_REACTIONS.map((e) => `<button data-react="${e}" aria-label="React with ${e}">${e}</button>`).join('');
    const del = m.userId === state.me.id ? `<span class="sep"></span><button class="danger" data-delete aria-label="Delete message" title="Delete">${ICON_TRASH}</button>` : '';
    return `<div class="msg-actions">${quick}<button data-react-pick aria-label="Add reaction" title="Add reaction">${ICON_ADD_REACTION}</button>${del}</div>`;
  }

  function messageNode(m, grouped) {
    const el = document.createElement('div');
    el.className = 'msg';
    el.dataset.id = m.id;
    const author = member(m.userId);

    if (m.type === 'join') {
      el.classList.add('system');
      const canWave = author.id && author.id !== state.me.id;
      el.innerHTML = `<div class="sys-icon">${ICON_JOIN}</div>
        <div class="sys-line"><span><strong data-user="${esc(author.id)}">${esc(author.username)}</strong> just joined the club. Say hi!</span>
        <time class="msg-time" datetime="${new Date(m.createdAt).toISOString()}">${stamp(m.createdAt)}</time>
        ${canWave ? `<button class="wave-btn" data-wave="${esc(author.username)}">Wave 👋</button>` : ''}</div>`;
      return el;
    }

    if (grouped) el.classList.add('grouped');
    if (m.userId !== state.me.id && mentionsMe(m)) el.classList.add('mentions-me');

    const left = grouped
      ? `<span class="msg-gutter">${timeFmt.format(m.createdAt)}</span>`
      : `<img class="avatar" src="${esc(author.avatar)}" alt="" width="40" height="40" data-user="${esc(author.id)}">`;
    const meta = grouped ? '' : `<div class="msg-meta"><button class="msg-author" data-user="${esc(author.id)}">${esc(author.username)}</button>
      ${adminTag(author)}${levelTag(author.level)}<time class="msg-time" datetime="${new Date(m.createdAt).toISOString()}">${stamp(m.createdAt)}</time></div>`;
    const text = m.text ? `<div class="msg-text${isJumbo(m.text) ? ' jumbo' : ''}">${renderText(m.text)}</div>` : '';

    el.innerHTML = `${left}<div class="msg-body">${meta}${text}${attachmentsHtml(m)}${youtubeHtml(m.text)}
      <div class="reactions">${reactionsHtml(m)}</div></div>${actionsHtml(m)}`;
    return el;
  }

  function isGrouped(m, prev) {
    return Boolean(prev) && m.type === 'user' && prev.type === 'user' && prev.userId === m.userId
      && m.createdAt - prev.createdAt < GROUP_WINDOW && sameDay(m.createdAt, prev.createdAt);
  }

  function appendTo(container, m, prev) {
    if (!prev || !sameDay(m.createdAt, prev.createdAt)) {
      const d = document.createElement('div');
      d.className = 'day-divider mono';
      d.setAttribute('role', 'separator');
      d.textContent = dayLabel(m.createdAt);
      container.appendChild(d);
    }
    const node = messageNode(m, isGrouped(m, prev));
    container.appendChild(node);
    return node;
  }

  function renderAll() {
    const frag = document.createDocumentFragment();
    let prev = null;
    for (const m of state.messages) { appendTo(frag, m, prev); prev = m; }
    els.messages.replaceChildren(frag);
    els.welcome.hidden = state.hasMore;
  }

  // Re-render without the view jumping.
  function rerenderKeepingScroll() {
    const atBottom = state.stick;
    const top = els.scroller.scrollTop;
    renderAll();
    if (atBottom) scrollToBottom(); else els.scroller.scrollTop = top;
  }

  function scrollToBottom(smooth) {
    els.scroller.scrollTo({ top: els.scroller.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    state.stick = true;
    hideNewPill();
  }

  function hideNewPill() {
    els.newPill.hidden = true;
    if (state.unread && !document.hidden) { state.unread = 0; updateTitle(); }
  }

  // ======================================================================
  // History
  // ======================================================================
  function loadLatest() {
    const room = state.room;
    socket.emit('history', { room }, (res) => {
      if (room !== state.room || !res || res.error) return;
      state.messages = res.messages;
      state.hasMore = res.hasMore;
      renderAll();
      scrollToBottom();
      requestAnimationFrame(() => scrollToBottom());
      markDmRead();
    });
  }

  function loadOlder() {
    if (!state.hasMore || state.loadingOlder || !state.messages.length) return state.loadingOlder || Promise.resolve();
    const room = state.room;
    els.loader.hidden = false;
    state.loadingOlder = new Promise((resolve) => {
      socket.emit('history', { room, before: state.messages[0].id }, (res) => {
        els.loader.hidden = true;
        state.loadingOlder = null;
        if (room !== state.room || !res || res.error) return resolve();
        const prevHeight = els.scroller.scrollHeight;
        const prevTop = els.scroller.scrollTop;
        state.messages = [...res.messages, ...state.messages];
        state.hasMore = res.hasMore;
        renderAll();
        els.scroller.scrollTop = els.scroller.scrollHeight - prevHeight + prevTop;
        resolve();
      });
    });
    return state.loadingOlder;
  }

  els.scroller.addEventListener('scroll', () => {
    const fromBottom = els.scroller.scrollHeight - els.scroller.scrollTop - els.scroller.clientHeight;
    state.stick = fromBottom < 80;
    if (state.stick) hideNewPill();
    if (els.scroller.scrollTop < 300) loadOlder();
  }, { passive: true });

  // Keep pinned to the bottom while images and videos load in.
  els.messages.addEventListener('load', () => { if (state.stick) scrollToBottom(); }, true);
  els.messages.addEventListener('loadedmetadata', () => { if (state.stick) scrollToBottom(); }, true);

  els.newPill.addEventListener('click', () => scrollToBottom(true));

  // ======================================================================
  // Members, rooms, me
  // ======================================================================
  function indexMembers() {
    state.byName = new Map([...state.members.values()].map((m) => [m.username.toLowerCase(), m]));
  }

  function renderMe() {
    const me = state.me;
    for (const img of [$('#me-avatar'), $('#me-avatar-lg')]) img.src = me.avatar;
    $('#me-username').innerHTML = esc(me.username) + adminTag(me);
    $('#me-level').textContent = levelText(me.level) || 'No level picked yet';
  }

  function memberItem(m, isOnline) {
    const li = document.createElement('li');
    li.innerHTML = `<button class="member" data-user="${esc(m.id)}">
      <span class="member-avatar"><img class="avatar" src="${esc(m.avatar)}" alt="" width="34" height="34"><span class="status-dot${isOnline ? ' online' : ''}"></span></span>
      <span class="member-info"><span class="member-name"><span class="name-text">${esc(m.username)}</span>${adminTag(m)}${m.id === state.me.id ? '<span class="you">you</span>' : ''}</span>
      ${m.level ? `<span class="member-level">${esc(levelText(m.level))}</span>` : ''}</span></button>`;
    return li;
  }

  function renderMembers() {
    const all = [...state.members.values()].sort((a, b) => a.username.localeCompare(b.username));
    const on = all.filter((m) => state.online.has(m.id));
    const off = all.filter((m) => !state.online.has(m.id));
    $('#online-list').replaceChildren(...on.map((m) => memberItem(m, true)));
    $('#offline-list').replaceChildren(...off.map((m) => memberItem(m, false)));
    $('#online-label').textContent = on.length;
    $('#offline-label').textContent = off.length;
    $('#offline-list').parentElement.hidden = off.length === 0;
    $('#member-count').textContent = `${all.length} member${all.length === 1 ? '' : 's'}`;
    $('#online-count').textContent = on.length;
  }

  function renderRooms() {
    const list = $('#room-list');
    list.replaceChildren(...state.config.rooms.map((r) => {
      const li = document.createElement('li');
      const current = r.id === state.room;
      li.innerHTML = `<a class="room-link${state.unreadRooms.has(r.id) ? ' unread' : ''}" href="#${esc(r.id)}" data-room="${esc(r.id)}"${current ? ' aria-current="page"' : ''}>
        <span class="hash" aria-hidden="true">#</span><span>${esc(r.name)}</span></a>`;
      return li;
    }));
  }

  // Top bar title + the welcome block at the top of a room or conversation.
  function renderHeader() {
    const hash = $('#room-hash'), avatar = $('#room-avatar'), name = $('#room-name');
    const blockBtn = $('#block-btn');
    hash.hidden = true;
    avatar.hidden = true;
    blockBtn.hidden = true;
    $('#room-level').innerHTML = '';
    $('#room-topic').textContent = '';

    if (!roomVisible()) {
      name.textContent = { home: 'Home', learn: 'Learn', messages: 'Messages', quotes: 'Quotes', ideas: 'Ideas', forum: 'Forum' }[state.section] || '';
      updateTitle();
      return;
    }
    const r = roomInfo(state.room);
    if (!r) return;
    const welcomeIcon = $('#room-welcome .welcome-icon');
    if (r.dm) {
      const u = r.other;
      const blocked = state.blocked.has(u.id);
      avatar.hidden = false;
      avatar.src = u.avatar;
      name.textContent = u.username;
      $('#room-level').innerHTML = adminTag(u) + levelTag(u.level);
      welcomeIcon.innerHTML = `<img class="avatar" src="${esc(u.avatar)}" alt="" width="68" height="68">`;
      $('#room-welcome h2').textContent = u.username;
      $('#welcome-topic').textContent = `This is the start of your private conversation with ${u.username}. Only the two of you can see it.`;
      els.input.placeholder = `Message ${u.username}`;
      $('#search-input').placeholder = 'Search this conversation';
      blockBtn.hidden = false;
      blockBtn.title = blocked ? 'Unblock' : 'Block';
      blockBtn.setAttribute('aria-label', `${blocked ? 'Unblock' : 'Block'} ${u.username}`);
      blockBtn.setAttribute('aria-pressed', String(blocked));
      $('#blocked-name').textContent = u.username;
      $('#blocked-note').hidden = !blocked;
      els.composer.hidden = blocked;
    } else {
      hash.hidden = false;
      name.textContent = r.name;
      $('#room-topic').textContent = r.topic || '';
      welcomeIcon.textContent = '#';
      $('#room-welcome h2').textContent = `Welcome to #${r.name}`;
      $('#welcome-topic').textContent = `This is the very start of #${r.name}. ${r.topic ? r.topic + '.' : ''}`;
      els.input.placeholder = `Message #${r.name}`;
      $('#search-input').placeholder = `Search #${r.name}`;
      $('#blocked-note').hidden = true;
      els.composer.hidden = false;
    }
    updateTitle();
  }

  // Open a room or a private conversation in the message area.
  function openRoom(id) {
    if (!roomInfo(id)) return;
    if (isDm(id)) state.lastDm = id; else state.lastChatRoom = id;
    app.dataset.dm = isDm(id) ? 'open' : 'none';
    closeSidebar();
    if (id === state.room) {
      renderHeader();
      renderDmList();
      markDmRead();
      if (state.stick) requestAnimationFrame(() => scrollToBottom());
      return;
    }
    state.room = id;
    state.unreadRooms.delete(id);
    state.messages = [];
    state.typing.clear();
    renderTyping();
    renderRooms();
    renderDmList();
    renderHeader();
    els.messages.replaceChildren();
    loadLatest();
  }

  $('#room-list').addEventListener('click', (e) => {
    const link = e.target.closest('[data-room]');
    if (!link) return;
    e.preventDefault();
    openRoom(link.dataset.room);
  });

  // ======================================================================
  // Sections: Home / Chat / Messages / Learn
  // ======================================================================
  // 'ideas' is a page opened from Home; it has no footer button of its own.
  const SECTIONS = ['home', 'forum', 'chat', 'messages', 'quotes', 'learn', 'ideas'];
  const sectionFromPath = () => {
    const p = location.pathname.split('/')[1];
    return SECTIONS.includes(p) ? p : 'home';
  };
  const withFromQuery = () => {
    const name = new URLSearchParams(location.search).get('with');
    return name ? state.byName.get(name.toLowerCase())?.id || null : null;
  };

  function sectionUrl() {
    if (state.section === 'messages' && isDm(state.room)) return `/messages?with=${encodeURIComponent(roomInfo(state.room).name)}`;
    if (state.section === 'forum' && hooks.forum) return hooks.forum.url();
    return `/${state.section}`;
  }

  function showSection(name, { push = true, dmWith = null } = {}) {
    state.section = SECTIONS.includes(name) ? name : 'home';
    app.dataset.section = state.section;
    const footerSection = state.section === 'ideas' ? 'home' : state.section;
    for (const a of document.querySelectorAll('.fn-item')) {
      if (a.dataset.section === footerSection) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    closeFloating();
    closeSidebar();

    if (state.section === 'chat') {
      state.chatUnseen = false;
      openRoom(state.lastChatRoom || state.config.rooms[0].id);
    } else if (state.section === 'messages') {
      const target = dmWith && dmWith !== state.me.id ? dmRoomFor(state.me.id, dmWith)
        : isDm(state.room) ? state.room : state.lastDm;
      if (target && roomInfo(target)) openRoom(target);
      else app.dataset.dm = 'none';
    } else {
      app.dataset.dm = 'none';
      if (state.section === 'home') renderHome();
      if (state.section === 'quotes') { state.quotesUnseen = false; loadQuotes(); }
      if (state.section === 'ideas') loadIdeas();
      // On first load and back/forward, the forum reads which post to show from the address.
      if (state.section === 'forum') hooks.forum?.show({ fromUrl: !push });
    }
    if (state.section === 'home') maybeShowRequestPop();
    else closeRequestPop(false);
    if (state.section !== 'messages') app.dataset.dm = 'none';
    if (state.panel === 'search' && !roomVisible()) setPanel(narrow.matches ? 'none' : 'members');

    $('#open-sidebar').setAttribute('aria-label', state.section === 'messages' ? 'Open conversations' : 'Open rooms');
    $('#sidebar').setAttribute('aria-label', state.section === 'messages' ? 'Conversations' : 'Rooms');
    renderHeader();
    renderDmList();
    renderBadges();
    const url = sectionUrl();
    if (push && url !== location.pathname + location.search) history.pushState({}, '', url);
    else if (!push) history.replaceState({}, '', url);
    // "Edit profile" comes back to wherever you were.
    for (const link of document.querySelectorAll('a[href^="/setup"]')) link.href = `/setup?back=${encodeURIComponent(url)}`;
  }

  window.addEventListener('popstate', () => {
    if (state.started) showSection(sectionFromPath(), { push: false, dmWith: withFromQuery() });
  });

  document.querySelector('.footer-nav').addEventListener('click', (e) => {
    const link = e.target.closest('[data-section]');
    if (!link || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    if (link.dataset.section === 'forum') hooks.forum?.reset(); // the footer always lands on the post list
    showSection(link.dataset.section);
  });

  // ---------- Home ----------
  function renderHome() {
    const me = state.me;
    const isNew = state.greetedAs === 'new';
    $('#home-avatar').src = me.avatar;
    $('#home-date').textContent = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
    $('#home-greeting').innerHTML = `${isNew ? 'Welcome' : 'Welcome back'},<br><span class="name">${esc(me.username)}</span>`;
    $('#home-sub').textContent = isNew
      ? 'You’re officially one of the minds. Say hi in Chat whenever you’re ready.'
      : 'Good to see you again. Pick up where you left off.';
  }

  // ---------- Home popup: request things for the community ----------
  // Pops up on Home, but not every time: after "Not now" it waits 3 days, after sending 14 days.
  const requestPop = $('#request-pop');
  const REQUEST_SNOOZE = 3 * 864e5;
  const REQUEST_AFTER_SEND = 14 * 864e5;
  const REQUEST_AFTER_VISIT = 7 * 864e5;
  let requestTimer = null;
  let requestShownThisVisit = false;
  const requestKey = () => `request-popup:${state.me.id}`;
  function requestMemory() {
    try { return JSON.parse(localStorage.getItem(requestKey())) || {}; } catch { return {}; }
  }
  function rememberRequest(patch) {
    try { localStorage.setItem(requestKey(), JSON.stringify({ ...requestMemory(), ...patch })); } catch { /* private mode */ }
  }
  function requestDue() {
    const m = requestMemory();
    const now = Date.now();
    if (m.sentAt && now - m.sentAt < REQUEST_AFTER_SEND) return false;
    if (m.visitedAt && now - m.visitedAt < REQUEST_AFTER_VISIT) return false;
    if (m.snoozedAt && now - m.snoozedAt < REQUEST_SNOOZE) return false;
    return true;
  }
  function maybeShowRequestPop() {
    if (requestShownThisVisit || !requestDue()) return;
    clearTimeout(requestTimer);
    requestTimer = setTimeout(() => {
      if (state.section !== 'home') return;
      requestShownThisVisit = true;
      openRequestPop();
    }, 1600);
  }
  function openRequestPop() {
    clearTimeout(requestTimer);
    requestPop.hidden = false;
  }
  function closeRequestPop(snooze) {
    clearTimeout(requestTimer);
    if (requestPop.hidden) return;
    requestPop.hidden = true;
    if (snooze) rememberRequest({ snoozedAt: Date.now() });
  }
  // Pressing the popup (or the button on Home) opens the Ideas board.
  function goToIdeas() {
    rememberRequest({ visitedAt: Date.now() });
    closeRequestPop(false);
    showSection('ideas');
  }
  $('#home-suggest').addEventListener('click', goToIdeas);
  $('#request-close').addEventListener('click', (e) => { e.stopPropagation(); closeRequestPop(true); });
  $('#request-later').addEventListener('click', (e) => { e.stopPropagation(); closeRequestPop(true); });
  requestPop.addEventListener('click', goToIdeas);
  for (const btn of document.querySelectorAll('[data-go]')) btn.addEventListener('click', () => showSection(btn.dataset.go));

  // ---------- Ideas board: requests members vote on ----------
  const ideasList = $('#ideas-list');
  let ideaSort = 'top';
  let ideas = [];

  function ideaHtml(idea, rank) {
    const by = member(idea.userId);
    const lvl = levelInfo(by.level);
    return `<li class="idea" data-idea="${idea.id}">
      ${ideaSort === 'top' ? `<span class="idea-rank" aria-hidden="true">${String(rank).padStart(2, '0')}</span>` : ''}
      <button class="vote" type="button" data-vote="${idea.id}" aria-pressed="${idea.voted}"
              aria-label="${idea.voted ? 'Remove your vote' : 'Vote for this idea'} (${idea.votes} vote${idea.votes === 1 ? '' : 's'})">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>
        <span class="vote-count">${idea.votes}</span>
      </button>
      <div class="idea-main">
        <p class="idea-text">${esc(idea.text)}</p>
        <div class="idea-meta">
          <button class="quote-by" type="button" data-user="${esc(by.id)}"><img class="avatar" src="${esc(by.avatar)}" alt="" width="20" height="20"><strong>${esc(by.username)}</strong></button>${adminTag(by)}
          ${lvl ? `<span title="${esc(lvl.label)}">${esc(lvl.icon)}</span>` : ''}
          <span>· ${shortTime(idea.createdAt)}</span>
          ${idea.userId === state.me.id ? `<button class="idea-delete" type="button" data-delete-idea="${idea.id}">Delete</button>` : ''}
        </div>
      </div>
    </li>`;
  }

  function renderIdeas() {
    ideasList.innerHTML = ideas.map((idea, i) => ideaHtml(idea, i + 1)).join('');
    $('#ideas-empty').hidden = ideas.length > 0;
  }

  function loadIdeas() {
    const sort = ideaSort;
    socket.emit('ideas:list', { sort }, (res) => {
      if (sort !== ideaSort || !res?.ideas) return;
      ideas = res.ideas;
      renderIdeas();
    });
  }

  function setIdeaSort(sort) {
    ideaSort = sort;
    for (const b of document.querySelectorAll('[data-idea-sort]')) b.setAttribute('aria-selected', String(b.dataset.ideaSort === sort));
    loadIdeas();
  }
  for (const btn of document.querySelectorAll('[data-idea-sort]')) btn.addEventListener('click', () => setIdeaSort(btn.dataset.ideaSort));

  ideasList.addEventListener('click', async (e) => {
    const vote = e.target.closest('[data-vote]');
    if (vote) {
      socket.emit('idea:vote', { id: Number(vote.dataset.vote) }, (res) => res?.error && toast(res.error));
      return;
    }
    const del = e.target.closest('[data-delete-idea]');
    if (del) {
      const ok = await confirmAction('Delete your idea?', 'Its votes will be lost. This can’t be undone.', 'Delete');
      if (ok) socket.emit('idea:delete', { id: Number(del.dataset.deleteIdea) }, (res) => res?.error && toast(res.error));
      return;
    }
    const by = e.target.closest('[data-user]');
    if (by) openUserCard(by.dataset.user, by);
  });

  $('#idea-input').addEventListener('input', (e) => {
    $('#idea-count').textContent = e.target.value.length;
    $('#idea-error').textContent = '';
  });
  $('#idea-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#idea-form').requestSubmit(); }
  });
  $('#idea-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#idea-input').value.trim();
    if (text.length < 5) { $('#idea-error').textContent = 'Tell us a bit more about your idea.'; $('#idea-input').focus(); return; }
    const btn = $('#idea-submit');
    btn.disabled = true;
    socket.timeout(10000).emit('request:add', { text }, (err, res) => {
      btn.disabled = false;
      if (err || res?.error) { $('#idea-error').textContent = res?.error || 'Couldn’t post that. Check your connection.'; return; }
      rememberRequest({ sentAt: Date.now() });
      $('#idea-form').reset();
      $('#idea-count').textContent = '0';
      toast('Idea posted. Thanks for helping shape the community!');
      // Show it at the top of New so you can see it landed.
      if (ideaSort !== 'new') setIdeaSort('new');
    });
  });

  socket.on('idea:new', (idea) => {
    if (ideaSort !== 'new' || ideas.some((x) => x.id === idea.id)) return;
    if (idea.userId === state.me.id) idea.voted = true;
    ideas.unshift(idea);
    renderIdeas();
    ideasList.querySelector(`[data-idea="${idea.id}"]`)?.classList.add('enter');
  });

  socket.on('idea:votes', ({ id, votes, userId, voted }) => {
    const idea = ideas.find((x) => x.id === id);
    if (!idea) return;
    idea.votes = votes;
    if (userId === state.me.id) idea.voted = voted;
    const btn = ideasList.querySelector(`[data-vote="${id}"]`);
    if (!btn) return;
    btn.querySelector('.vote-count').textContent = votes;
    btn.setAttribute('aria-pressed', String(idea.voted));
    btn.setAttribute('aria-label', `${idea.voted ? 'Remove your vote' : 'Vote for this idea'} (${votes} vote${votes === 1 ? '' : 's'})`);
    btn.classList.remove('bump');
    void btn.offsetWidth;
    btn.classList.add('bump');
  });

  socket.on('idea:deleted', ({ id }) => {
    ideas = ideas.filter((x) => x.id !== id);
    renderIdeas();
  });

  // ---------- badges on the footer ----------
  function renderBadges() {
    const total = [...state.dms.values()].reduce((n, d) => n + (d.unread || 0), 0);
    const badge = $('#dm-badge');
    badge.hidden = total === 0;
    badge.textContent = total > 99 ? '99+' : String(total);
    $('#chat-dot').hidden = !state.chatUnseen || state.section === 'chat';
    $('#quotes-dot').hidden = !state.quotesUnseen || state.section === 'quotes';
    // Friend requests waiting: a count on the profile picture and in its menu
    const asks = state.friends.incoming.size;
    for (const el of [$('#friends-badge'), $('#dd-friends-count')]) {
      el.hidden = asks === 0;
      el.textContent = asks > 9 ? '9+' : String(asks);
    }
    updateTitle();
  }

  // ---------- quotes ----------
  const quotesGrid = $('#quotes-grid');
  const quoteDialog = $('#quote-dialog');

  function quoteCardHtml(qt) {
    const by = member(qt.userId);
    const mine = qt.userId === state.me.id;
    const size = qt.text.length <= 70 ? ' short' : qt.text.length > 170 ? ' long' : '';
    const author = qt.author || by.username;
    return `<article class="quote-card" data-quote="${qt.id}">
      <div class="quote-mark" aria-hidden="true">“</div>
      <blockquote class="quote-text${size}">${esc(qt.text)}</blockquote>
      <div class="quote-author mono">— ${esc(author)}</div>
      <div class="quote-foot">
        <button class="quote-by" type="button" data-user="${esc(by.id)}" title="Added by ${esc(by.username)}">
          <img class="avatar" src="${esc(by.avatar)}" alt="" width="22" height="22"><strong>${esc(by.username)}</strong>${adminTag(by)}
        </button>
        <span class="quote-time">· ${shortTime(qt.createdAt)}</span>
        <button class="quote-like" type="button" data-like="${qt.id}" aria-pressed="${qt.liked}" aria-label="${qt.liked ? 'Remove fire' : 'This motivated me'}" title="This motivated me">
          <span aria-hidden="true">🔥</span><span class="count">${qt.likes}</span>
        </button>
        ${mine ? `<button class="quote-delete" type="button" data-delete-quote="${qt.id}" aria-label="Delete your quote" title="Delete">${ICON_TRASH}</button>` : ''}
      </div>
    </article>`;
  }

  function renderQuotes() {
    quotesGrid.innerHTML = state.quotes.map(quoteCardHtml).join('');
    $('#quotes-empty').hidden = state.quotes.length > 0;
  }

  function loadQuotes() {
    const sort = state.quoteSort;
    socket.emit('quotes:list', { sort }, (res) => {
      if (sort !== state.quoteSort || !res?.quotes) return;
      state.quotes = res.quotes;
      renderQuotes();
    });
  }

  for (const btn of document.querySelectorAll('[data-sort]')) {
    btn.addEventListener('click', () => {
      state.quoteSort = btn.dataset.sort;
      for (const b of document.querySelectorAll('[data-sort]')) b.setAttribute('aria-selected', String(b === btn));
      loadQuotes();
    });
  }

  quotesGrid.addEventListener('click', async (e) => {
    const like = e.target.closest('[data-like]');
    if (like) {
      socket.emit('quote:like', { id: Number(like.dataset.like) }, (res) => res?.error && toast(res.error));
      return;
    }
    const del = e.target.closest('[data-delete-quote]');
    if (del) {
      const ok = await confirmAction('Delete your quote?', 'It will be removed for everyone. This can’t be undone.', 'Delete');
      if (ok) socket.emit('quote:delete', { id: Number(del.dataset.deleteQuote) }, (res) => res?.error && toast(res.error));
      return;
    }
    const by = e.target.closest('[data-user]');
    if (by) openUserCard(by.dataset.user, by);
  });

  // add-a-quote box
  function openQuoteDialog() {
    closeFloating();
    $('#quote-form').reset();
    $('#quote-count').textContent = '0';
    $('#quote-error').textContent = '';
    quoteDialog.showModal();
    $('#quote-text').focus();
  }
  $('#add-quote-btn').addEventListener('click', openQuoteDialog);
  $('#quote-dialog-close').addEventListener('click', () => quoteDialog.close());
  $('#quote-cancel').addEventListener('click', () => quoteDialog.close());
  quoteDialog.addEventListener('click', (e) => {
    if (e.target !== quoteDialog) return;
    const r = quoteDialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) quoteDialog.close();
  });
  $('#quote-text').addEventListener('input', (e) => {
    $('#quote-count').textContent = e.target.value.length;
    $('#quote-error').textContent = '';
  });
  $('#quote-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#quote-text').value.trim();
    const author = $('#quote-author').value.trim();
    if (text.length < 3) { $('#quote-error').textContent = 'Write the quote first.'; $('#quote-text').focus(); return; }
    const btn = $('#quote-submit');
    btn.disabled = true;
    socket.timeout(10000).emit('quote:add', { text, author }, (err, res) => {
      btn.disabled = false;
      if (err || res?.error) { $('#quote-error').textContent = res?.error || 'Couldn’t post that. Check your connection.'; return; }
      quoteDialog.close();
      toast('Quote posted. Thanks for keeping the minds moving.');
      if (state.quoteSort !== 'new') {
        state.quoteSort = 'new';
        for (const b of document.querySelectorAll('[data-sort]')) b.setAttribute('aria-selected', String(b.dataset.sort === 'new'));
        loadQuotes();
      }
    });
  });

  socket.on('quote:new', (qt) => {
    if (qt.userId !== state.me?.id && state.section !== 'quotes') { state.quotesUnseen = true; renderBadges(); }
    if (state.quoteSort !== 'new' || state.quotes.some((x) => x.id === qt.id)) return;
    state.quotes.unshift(qt);
    renderQuotes();
    quotesGrid.querySelector(`[data-quote="${qt.id}"]`)?.classList.add('enter');
  });

  socket.on('quote:likes', ({ id, likes, userId, liked }) => {
    const qt = state.quotes.find((x) => x.id === id);
    if (!qt) return;
    qt.likes = likes;
    if (userId === state.me.id) qt.liked = liked;
    const btn = quotesGrid.querySelector(`[data-like="${id}"]`);
    if (!btn) return;
    btn.querySelector('.count').textContent = likes;
    btn.setAttribute('aria-pressed', String(qt.liked));
    btn.setAttribute('aria-label', qt.liked ? 'Remove fire' : 'This motivated me');
    btn.classList.remove('bump');
    void btn.offsetWidth;
    btn.classList.add('bump');
  });

  socket.on('quote:deleted', ({ id }) => {
    state.quotes = state.quotes.filter((x) => x.id !== id);
    renderQuotes();
  });

  // ---------- conversation list ----------
  function dmPreview(m) {
    if (!m) return '';
    const who = m.userId === state.me.id ? 'You: ' : '';
    if (m.text) return who + m.text.replace(/\s+/g, ' ');
    const kind = m.attachments?.[0]?.kind;
    return who + (kind === 'video' ? '🎥 Video' : kind === 'image' ? '📷 Photo' : 'Message deleted');
  }
  const shortTime = (ts) => (sameDay(ts, Date.now()) ? timeFmt.format(ts)
    : new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' }));

  function dmItemHtml(d) {
    const u = member(d.with);
    const current = state.section === 'messages' && state.room === d.room;
    return `<li><button class="dm-item${d.unread ? ' unread' : ''}" data-dm="${esc(d.room)}" aria-current="${current}">
      <span class="member-avatar"><img class="avatar" src="${esc(u.avatar)}" alt="" width="38" height="38"><span class="status-dot${state.online.has(u.id) ? ' online' : ''}"></span></span>
      <span class="dm-main"><span class="dm-top"><span class="dm-name"><span class="name-text">${esc(u.username)}</span>${adminTag(u)}</span><span class="dm-time">${shortTime(d.last.createdAt)}</span></span>
      <span class="dm-preview">${esc(dmPreview(d.last))}</span></span>
      ${d.unread ? `<span class="dm-count">${d.unread > 99 ? '99+' : d.unread}</span>` : ''}</button></li>`;
  }

  function renderDmList() {
    if (!state.me) return;
    const list = [...state.dms.values()].filter((d) => d.last).sort((a, b) => b.last.id - a.last.id);
    const html = list.map(dmItemHtml).join('');
    $('#dm-list').innerHTML = html;
    $('#dm-list-inline').innerHTML = html;
    $('#dm-list-empty').hidden = list.length > 0;
  }

  for (const list of [$('#dm-list'), $('#dm-list-inline')]) {
    list.addEventListener('click', (e) => {
      const item = e.target.closest('[data-dm]');
      if (!item) return;
      openRoom(item.dataset.dm);
      history.pushState({}, '', sectionUrl());
    });
  }

  function trackDmMessage(m) {
    const d = state.dms.get(m.room) || { room: m.room, with: dmOther(m.room), last: null, unread: 0 };
    d.last = m;
    const looking = state.section === 'messages' && state.room === m.room && !document.hidden;
    if (m.userId !== state.me.id && !looking) d.unread = (d.unread || 0) + 1;
    state.dms.set(m.room, d);
    renderDmList();
    renderBadges();
  }

  function markDmRead() {
    if (!isDm(state.room) || state.section !== 'messages' || document.hidden) return;
    const d = state.dms.get(state.room);
    const lastId = state.messages.length ? state.messages[state.messages.length - 1].id : d?.last?.id;
    if (d && d.unread) { d.unread = 0; renderDmList(); renderBadges(); }
    if (lastId) socket.emit('dm:read', { room: state.room, lastId });
  }

  // ---------- new message picker ----------
  const dmPicker = $('#dm-picker');
  function renderPickList(query) {
    const q = query.trim().toLowerCase();
    const people = [...state.members.values()]
      .filter((m) => m.id !== state.me.id && (!q || m.username.toLowerCase().includes(q)))
      .sort((a, b) => (state.online.has(b.id) - state.online.has(a.id)) || a.username.localeCompare(b.username));
    $('#dm-picker-list').innerHTML = people.length ? people.map((m) => `<li><button class="dm-pick" data-pick="${esc(m.id)}">
      <span class="member-avatar"><img class="avatar" src="${esc(m.avatar)}" alt="" width="36" height="36"><span class="status-dot${state.online.has(m.id) ? ' online' : ''}"></span></span>
      <span class="member-info"><span class="member-name"><span class="name-text">${esc(m.username)}</span>${adminTag(m)}</span>${m.level ? `<span class="member-level">${esc(levelText(m.level))}</span>` : ''}</span>
    </button></li>`).join('') : `<li class="dm-pick-empty">${q ? 'No members match that.' : 'No other members yet. Invite a friend!'}</li>`;
  }
  function openDmPicker() {
    closeFloating();
    $('#dm-picker-search').value = '';
    renderPickList('');
    dmPicker.showModal();
    $('#dm-picker-search').focus();
  }
  $('#new-dm-btn').addEventListener('click', openDmPicker);
  $('#new-dm-btn-2').addEventListener('click', openDmPicker);
  $('#dm-picker-close').addEventListener('click', () => dmPicker.close());
  $('#dm-picker-search').addEventListener('input', (e) => renderPickList(e.target.value));
  $('#dm-picker-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#dm-picker-list [data-pick]')?.click(); }
  });
  dmPicker.addEventListener('click', (e) => {
    if (e.target === dmPicker) {
      const r = dmPicker.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dmPicker.close();
      return;
    }
    const pick = e.target.closest('[data-pick]');
    if (!pick) return;
    dmPicker.close();
    showSection('messages', { dmWith: pick.dataset.pick });
  });

  // ---------- block / unblock ----------
  function setBlocked(userId, block) {
    const u = member(userId);
    socket.emit('block', { userId, block }, (res) => {
      if (res?.error) return toast(res.error);
      toast(block ? `Blocked ${u.username}.` : `Unblocked ${u.username}.`);
    });
  }
  $('#block-btn').addEventListener('click', async () => {
    if (!isDm(state.room)) return;
    const u = roomInfo(state.room).other;
    if (state.blocked.has(u.id)) return setBlocked(u.id, false);
    const ok = await confirmAction(`Block ${u.username}?`,
      'Neither of you will be able to send private messages to the other until you unblock them.', 'Block');
    if (ok) setBlocked(u.id, true);
  });
  $('#unblock-inline').addEventListener('click', () => {
    if (isDm(state.room)) setBlocked(roomInfo(state.room).other.id, false);
  });

  // ======================================================================
  // Socket events
  // ======================================================================
  socket.on('connect_error', (err) => {
    if (err?.message === 'unauthorized') location.href = '/?login=1';
    else els.conn.hidden = false;
  });
  socket.on('disconnect', (reason) => {
    els.conn.hidden = false;
    // The server closed this connection, e.g. after a password change logged this device out.
    // Try once more: if the login is gone, connect_error sends this tab to the login page.
    if (reason === 'io server disconnect') socket.connect();
  });
  socket.on('connect', () => { els.conn.hidden = true; });

  socket.on('init', (data) => {
    state.me = data.me;
    state.config = data.config;
    state.members = new Map(data.members.map((m) => [m.id, m]));
    state.online = new Set(data.online);
    state.dms = new Map((data.dms || []).map((d) => [d.room, d]));
    state.blocked = new Set(data.blocked || []);
    setFriends(data.friends);
    $('#admin-link').hidden = !data.me.isAdmin;
    if (!state.greetedAs) state.greetedAs = data.me.isNew ? 'new' : 'back';
    indexMembers();
    renderMe();
    renderRooms();
    renderMembers();
    setPanel(state.panel);
    if (!state.started) {
      state.started = true;
      showSection(sectionFromPath(), { push: false, dmWith: withFromQuery() });
    } else {
      // Reconnected: refresh whatever is on screen.
      renderHeader();
      renderDmList();
      renderBadges();
      if (state.room && roomVisible()) loadLatest();
    }
  });

  socket.on('friends', (data) => {
    setFriends(data);
    renderBadges();
    if (friendsDialog.open) renderFriends();
    if (!els.userCard.hidden && els.userCard.dataset.user) refreshUserCardFriend(els.userCard.dataset.user);
    hooks.forum?.friendsChanged?.();
  });
  socket.on('friend:notify', ({ type, userId }) => {
    const who = member(userId).username;
    toast(type === 'request'
      ? `${who} sent you a friend request. Open Friends from your profile picture to answer.`
      : `${who} accepted your friend request. You’re friends now.`);
  });

  // Admins only: someone just created an account.
  socket.on('admin:signup', (m) => {
    toast(`New signup: ${m.name.split(' ')[0]}${Number.isFinite(m.age) ? `, ${m.age}` : ''}. See everyone in the Admin dashboard.`);
  });

  socket.on('message:new', (m) => {
    if (isDm(m.room)) trackDmMessage(m);
    if (m.room !== state.room) {
      if (!isDm(m.room)) {
        state.unreadRooms.add(m.room);
        renderRooms();
        if (state.section !== 'chat' && m.userId !== state.me.id) { state.chatUnseen = true; renderBadges(); }
      }
      return;
    }
    if (!isDm(m.room) && state.section !== 'chat' && m.userId !== state.me.id) { state.chatUnseen = true; renderBadges(); }
    if (state.messages.some((x) => x.id === m.id)) return;
    const prev = state.messages[state.messages.length - 1];
    state.messages.push(m);
    const node = appendTo(els.messages, m, prev);
    node.classList.add('enter');

    if (state.typing.has(m.userId)) { clearTimeout(state.typing.get(m.userId).timer); state.typing.delete(m.userId); renderTyping(); }

    const mine = m.userId === state.me.id;
    if (mine || state.stick) scrollToBottom();
    else els.newPill.hidden = false;
    // DMs are counted on the Messages badge instead.
    if (!mine && !isDm(m.room) && roomVisible() && (document.hidden || !state.stick)) { state.unread++; updateTitle(); }
    if (isDm(m.room)) markDmRead();
  });

  socket.on('message:deleted', ({ id, room }) => {
    const d = state.dms.get(room);
    if (d && d.last && d.last.id === id) {
      const remaining = room === state.room ? state.messages.filter((m) => m.id !== id) : [];
      d.last = remaining.length ? remaining[remaining.length - 1] : { ...d.last, text: '', attachments: [] };
      renderDmList();
    }
    if (room !== state.room) return;
    const before = state.messages.length;
    state.messages = state.messages.filter((m) => m.id !== id);
    if (state.messages.length !== before) rerenderKeepingScroll();
  });

  socket.on('reaction:update', ({ messageId, reactions }) => {
    const m = state.messages.find((x) => x.id === messageId);
    if (!m) return;
    const old = m.reactions || {};
    m.reactions = reactions;
    const box = $(`.msg[data-id="${messageId}"] .reactions`, els.messages);
    if (!box) return;
    const nearBottom = state.stick;
    box.innerHTML = reactionsHtml(m);
    for (const chip of box.querySelectorAll('.reaction')) {
      const e = chip.dataset.emoji;
      if ((old[e]?.length || 0) !== (reactions[e]?.length || 0)) chip.classList.add('bump');
    }
    if (nearBottom) scrollToBottom();
  });

  socket.on('member:join', (m) => {
    state.members.set(m.id, m);
    indexMembers();
    renderMembers();
  });

  socket.on('member:update', (m) => {
    state.members.set(m.id, m);
    indexMembers();
    if (m.id === state.me.id) { Object.assign(state.me, m); renderMe(); if (state.section === 'home') renderHome(); }
    renderMembers();
    renderDmList();
    if (roomVisible()) renderHeader();
    rerenderKeepingScroll();
  });

  socket.on('presence', ({ userId, online }) => {
    if (online) state.online.add(userId); else state.online.delete(userId);
    renderMembers();
    renderDmList();
  });

  socket.on('blocks', ({ blocked }) => {
    state.blocked = new Set(blocked);
    renderHeader();
  });

  socket.on('typing', ({ room, userId }) => {
    if (userId === state.me?.id) return;
    const prev = state.typing.get(userId);
    if (prev) clearTimeout(prev.timer);
    state.typing.set(userId, {
      room,
      timer: setTimeout(() => { state.typing.delete(userId); renderTyping(); }, 4000)
    });
    renderTyping();
  });

  function renderTyping() {
    const names = [...state.typing.entries()].filter(([, t]) => t.room === state.room).map(([id]) => `<strong>${esc(member(id).username)}</strong>`);
    let text = '';
    if (names.length === 1) text = `${names[0]} is typing…`;
    else if (names.length === 2) text = `${names[0]} and ${names[1]} are typing…`;
    else if (names.length === 3) text = `${names[0]}, ${names[1]} and ${names[2]} are typing…`;
    else if (names.length > 3) text = 'Several people are typing…';
    els.typing.innerHTML = text ? `<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>${text}` : '';
  }

  // ======================================================================
  // Composer
  // ======================================================================
  function autoresize() {
    els.input.style.height = 'auto';
    els.input.style.height = `${Math.min(els.input.scrollHeight, 200)}px`;
  }

  function updateSend() {
    const has = els.input.value.trim().length > 0 || state.pending.length > 0;
    els.send.disabled = !has || state.sending;
  }

  els.input.addEventListener('input', () => {
    autoresize();
    updateSend();
    const now = Date.now();
    if (els.input.value.trim() && now - state.lastTypingSent > 2500) {
      state.lastTypingSent = now;
      socket.emit('typing', { room: state.room });
    }
  });

  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && finePointer.matches) {
      e.preventDefault();
      send();
    }
  });

  els.composer.addEventListener('submit', (e) => { e.preventDefault(); send(); });

  function insertAtCursor(text) {
    const { selectionStart: s, selectionEnd: en } = els.input;
    els.input.setRangeText(text, s ?? els.input.value.length, en ?? els.input.value.length, 'end');
    els.input.dispatchEvent(new Event('input'));
    els.input.focus();
  }

  async function send(overrideText) {
    if (state.sending) return;
    const usingInput = overrideText === undefined;
    const text = usingInput ? els.input.value.trim() : overrideText;
    const max = state.config.maxMessageLength;
    if (!text && !(usingInput && state.pending.length)) return;
    if (text.length > max) { toast(`Messages can be up to ${max} characters (yours is ${text.length}).`); return; }

    state.sending = true;
    updateSend();
    let uploadIds = [];
    if (usingInput && state.pending.length) {
      try {
        uploadIds = await uploadPending();
      } catch (err) {
        toast(err.message);
        state.sending = false;
        updateSend();
        return;
      }
    }

    const saved = els.input.value;
    if (usingInput) { els.input.value = ''; autoresize(); }
    socket.timeout(10000).emit('message:send', { room: state.room, text, uploadIds }, (err, res) => {
      state.sending = false;
      if (err || res?.error) {
        toast(res?.error || 'Message didn’t send. Check your connection.');
        if (usingInput && !els.input.value) { els.input.value = saved; autoresize(); }
      } else if (usingInput) {
        clearPending();
      }
      updateSend();
    });
    updateSend();
  }

  // ---------- attachments ----------
  function addFiles(fileList) {
    const files = [...fileList];
    const max = state.config.maxAttachmentsPerMessage;
    for (const file of files) {
      const kind = IMAGE_TYPES.includes(file.type) ? 'image' : VIDEO_TYPES.includes(file.type) ? 'video' : null;
      if (!kind) { toast(`${file.name || 'That file'}: only photos and videos for now.`); continue; }
      const limit = kind === 'video' ? state.config.maxVideoBytes : state.config.maxUploadBytes;
      if (file.size > limit) { toast(`${file.name} is over ${fmtSize(limit)}.`); continue; }
      if (state.pending.length >= max) { toast(`Up to ${max} attachments per message.`); break; }
      state.pending.push({ key: `${Date.now()}-${Math.random().toString(36).slice(2)}`, file, kind, url: URL.createObjectURL(file), uploadId: null });
    }
    renderPending();
    els.input.focus();
  }

  function renderPending() {
    els.pending.hidden = state.pending.length === 0;
    els.pending.replaceChildren(...state.pending.map((p) => {
      const chip = document.createElement('div');
      chip.className = 'chip';
      chip.dataset.key = p.key;
      chip.innerHTML = `${p.kind === 'image'
        ? `<img class="chip-thumb" src="${p.url}" alt="">`
        : `<video class="chip-thumb" src="${p.url}" muted preload="metadata"></video>`}
        <div class="chip-name" title="${esc(p.file.name)}">${esc(p.file.name || p.kind)} · ${fmtSize(p.file.size)}</div>
        <span class="chip-progress"></span>
        <button type="button" class="chip-remove" aria-label="Remove ${esc(p.file.name)}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>`;
      return chip;
    }));
    updateSend();
  }

  els.pending.addEventListener('click', (e) => {
    const btn = e.target.closest('.chip-remove');
    if (!btn || state.sending) return;
    const key = btn.closest('.chip').dataset.key;
    const i = state.pending.findIndex((p) => p.key === key);
    if (i >= 0) { URL.revokeObjectURL(state.pending[i].url); state.pending.splice(i, 1); }
    renderPending();
  });

  function clearPending() {
    state.pending.forEach((p) => URL.revokeObjectURL(p.url));
    state.pending = [];
    renderPending();
  }

  function uploadPending() {
    const todo = state.pending.filter((p) => !p.uploadId);
    if (!todo.length) return Promise.resolve(state.pending.map((p) => p.uploadId));
    return new Promise((resolve, reject) => {
      const form = new FormData();
      todo.forEach((p) => form.append('files', p.file, p.file.name || `${p.kind}`));
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload');
      xhr.upload.onprogress = (e) => {
        if (!e.lengthComputable) return;
        const pct = `${Math.round((e.loaded / e.total) * 100)}%`;
        todo.forEach((p) => els.pending.querySelector(`[data-key="${p.key}"] .chip-progress`)?.style.setProperty('--p', pct));
      };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
        if (xhr.status >= 200 && xhr.status < 300 && Array.isArray(data.files)) {
          data.files.forEach((f, i) => { todo[i].uploadId = f.id; });
          resolve(state.pending.map((p) => p.uploadId));
        } else {
          reject(new Error(data.error || 'Upload failed. Try again.'));
        }
      };
      xhr.onerror = () => reject(new Error('Upload failed. Check your connection.'));
      xhr.send(form);
    });
  }

  // ---------- "+" menu: photo / video / link ----------
  const attachBtn = $('#attach-btn');
  const attachMenu = $('#attach-menu');
  const linkPopover = $('#link-popover');
  const linkInput = $('#link-input');
  const linkErr = $('#link-err');
  const ACCEPT = { photo: IMAGE_TYPES.join(','), video: VIDEO_TYPES.join(',') };

  function openAttachMenu() {
    closeFloating();
    attachMenu.hidden = false;
    attachBtn.setAttribute('aria-expanded', 'true');
    placePopover(attachMenu, attachBtn, 'above-start');
    attachMenu.querySelector('[role="menuitem"]').focus();
  }
  function closeAttachMenu() {
    if (attachMenu.hidden) return;
    attachMenu.hidden = true;
    attachBtn.setAttribute('aria-expanded', 'false');
  }
  function openLinkBox() {
    closeFloating();
    linkInput.value = '';
    linkErr.textContent = '';
    linkPopover.hidden = false;
    placePopover(linkPopover, attachBtn, 'above-start');
    linkInput.focus();
  }
  function closeLinkBox() { linkPopover.hidden = true; }

  attachBtn.addEventListener('click', () => (attachMenu.hidden ? openAttachMenu() : closeAttachMenu()));

  attachMenu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-attach]');
    if (!item) return;
    const kind = item.dataset.attach;
    closeAttachMenu();
    if (kind === 'link') return openLinkBox();
    els.fileInput.accept = ACCEPT[kind];
    els.fileInput.click();
  });

  attachMenu.addEventListener('keydown', (e) => {
    const items = [...attachMenu.querySelectorAll('[role="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  });

  // Accept "yourstore.com" as well as full links; only http(s).
  function normaliseLink(raw) {
    const text = raw.trim();
    if (!text || /\s/.test(text)) return null;
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
      if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return null;
      return url.href;
    } catch {
      return null;
    }
  }

  $('#link-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const link = normaliseLink(linkInput.value);
    if (!link) { linkErr.textContent = 'That doesn’t look like a link. Try something like yourstore.com'; linkInput.focus(); return; }
    closeLinkBox();
    const before = els.input.value && !/\s$/.test(els.input.value.slice(0, els.input.selectionStart ?? els.input.value.length)) ? ' ' : '';
    insertAtCursor(`${before}${link} `);
  });
  linkInput.addEventListener('input', () => { linkErr.textContent = ''; });
  els.fileInput.addEventListener('change', () => { addFiles(els.fileInput.files); els.fileInput.value = ''; });

  els.input.addEventListener('paste', (e) => {
    const files = e.clipboardData?.files;
    if (files && files.length) { e.preventDefault(); addFiles(files); }
  });

  // Drag and drop anywhere on the page
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; dragDepth++; els.drop.hidden = false; });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) els.drop.hidden = true; });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    els.drop.hidden = true;
    addFiles(e.dataTransfer.files);
  });

  // ======================================================================
  // Emoji picker (composer + reactions)
  // ======================================================================
  const picker = { onPick: null, anchor: null, built: false };
  const RECENT_KEY = 'recent-emoji';
  const recent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; } };
  function remember(emoji) {
    const list = [emoji, ...recent().filter((e) => e !== emoji)].slice(0, 16);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* private mode */ }
  }

  function pickerSections(query) {
    const cats = window.EMOJI_CATEGORIES;
    if (query) {
      const q = query.toLowerCase();
      const seen = new Set();
      const hits = [];
      for (const c of cats) for (const [e, words] of c.items) if (!seen.has(e) && words.includes(q)) { seen.add(e); hits.push(e); }
      return [{ id: 'results', label: 'Results', emojis: hits }];
    }
    const sections = cats.map((c) => ({ id: c.id, label: c.label, emojis: c.items.map(([e]) => e) }));
    const r = recent();
    if (r.length) sections.unshift({ id: 'recent', label: 'Recently used', emojis: r });
    return sections;
  }

  function renderPickerBody(query = '') {
    const body = $('#ep-body');
    const sections = pickerSections(query);
    if (query && !sections[0].emojis.length) { body.innerHTML = '<div class="ep-empty">No emoji found</div>'; return; }
    body.innerHTML = sections.map((s) => `<section id="ep-${s.id}"><div class="ep-section-title">${esc(s.label)}</div>
      <div class="ep-grid">${s.emojis.map((e) => `<button class="ep-emoji" data-emoji="${esc(e)}" aria-label="${esc(e)}">${esc(e)}</button>`).join('')}</div></section>`).join('');
  }

  function buildPicker() {
    if (picker.built) return;
    picker.built = true;
    $('#ep-tabs').innerHTML = window.EMOJI_CATEGORIES.map((c, i) =>
      `<button class="ep-tab" role="tab" data-cat="${c.id}" aria-selected="${i === 0}" title="${esc(c.label)}">${c.icon}</button>`).join('');
    $('#ep-tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-cat]');
      if (!tab) return;
      $('#ep-search').value = '';
      renderPickerBody();
      $(`#ep-${tab.dataset.cat}`)?.scrollIntoView({ block: 'start' });
      setActiveTab(tab.dataset.cat);
    });
    $('#ep-search').addEventListener('input', (e) => renderPickerBody(e.target.value.trim()));
    $('#ep-search').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('.ep-emoji', els.picker)?.click(); }
    });
    $('#ep-body').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-emoji]');
      if (!btn) return;
      remember(btn.dataset.emoji);
      const fn = picker.onPick;
      if (!e.shiftKey) closePicker();
      fn?.(btn.dataset.emoji);
    });
    $('#ep-body').addEventListener('scroll', () => {
      const body = $('#ep-body');
      const top = body.getBoundingClientRect().top;
      let current = null;
      for (const s of body.querySelectorAll('section')) if (s.getBoundingClientRect().top - top <= 40) current = s.id.slice(3);
      if (current) setActiveTab(current);
    }, { passive: true });
  }
  function setActiveTab(id) {
    for (const t of document.querySelectorAll('.ep-tab')) t.setAttribute('aria-selected', String(t.dataset.cat === id));
  }

  function openPicker(anchor, onPick) {
    buildPicker();
    if (!els.picker.hidden && picker.anchor === anchor) { closePicker(); return; }
    closeFloating();
    picker.onPick = onPick;
    picker.anchor = anchor;
    $('#ep-search').value = '';
    renderPickerBody();
    els.picker.hidden = false;
    placePopover(els.picker, anchor, 'above');
    if (finePointer.matches) $('#ep-search').focus();
  }
  function closePicker() {
    els.picker.hidden = true;
    picker.anchor = null;
    picker.onPick = null;
  }

  $('#emoji-btn').addEventListener('click', (e) => openPicker(e.currentTarget, (emoji) => insertAtCursor(emoji)));

  // ======================================================================
  // Message interactions (event delegation)
  // ======================================================================
  function toggleReaction(messageId, emoji) {
    socket.emit('reaction:toggle', { messageId: Number(messageId), emoji }, (res) => {
      if (res?.error) toast(res.error);
    });
  }

  const confirmDialog = $('#confirm');
  function confirmAction(title, text, okLabel) {
    $('#confirm-title').textContent = title;
    $('#confirm-text').textContent = text;
    $('#confirm-ok').textContent = okLabel;
    confirmDialog.returnValue = '';
    confirmDialog.showModal();
    return new Promise((resolve) => {
      confirmDialog.addEventListener('close', () => resolve(confirmDialog.returnValue === 'ok'), { once: true });
    });
  }

  els.messages.addEventListener('click', async (e) => {
    const t = e.target;
    const msgEl = t.closest('.msg');
    const id = msgEl?.dataset.id;

    const react = t.closest('[data-react]');
    if (react) return toggleReaction(id, react.dataset.react);

    const chip = t.closest('.reaction');
    if (chip) return toggleReaction(id, chip.dataset.emoji);

    const pick = t.closest('[data-react-pick]');
    if (pick) return openPicker(pick, (emoji) => toggleReaction(id, emoji));

    if (t.closest('[data-delete]')) {
      const ok = e.shiftKey || await confirmAction('Delete message?', 'This removes it for everyone. It can’t be undone.', 'Delete');
      if (ok) socket.emit('message:delete', { id: Number(id) }, (res) => res?.error && toast(res.error));
      return;
    }

    const user = t.closest('[data-user]');
    if (user && user.dataset.user) return openUserCard(user.dataset.user, user);

    const img = t.closest('img[data-full]');
    if (img) return openLightbox(img.dataset.full, img.alt);

    const yt = t.closest('[data-yt]');
    if (yt) {
      const frame = document.createElement('iframe');
      frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(yt.dataset.yt)}?autoplay=1&rel=0`;
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      frame.allowFullscreen = true;
      frame.title = 'YouTube video';
      yt.replaceChildren(frame);
      yt.removeAttribute('data-yt');
      return;
    }

    const wave = t.closest('[data-wave]');
    if (wave) {
      wave.disabled = true;
      send(`👋 Welcome @${wave.dataset.wave}!`);
      return;
    }

    // Touch screens: tap a message to show its actions.
    if (msgEl && !finePointer.matches && !t.closest('a, button, video')) {
      const was = msgEl.classList.contains('show-actions');
      els.messages.querySelectorAll('.show-actions').forEach((m) => m.classList.remove('show-actions'));
      if (!was) msgEl.classList.add('show-actions');
    }
  });

  // ======================================================================
  // Member card, lightbox
  // ======================================================================
  function openUserCard(userId, anchor) {
    const m = state.members.get(userId);
    if (!m) return;
    closeFloating();
    const isMe = m.id === state.me.id;
    const since = new Date(m.joinedAt).toLocaleDateString([], { month: 'long', year: 'numeric' });
    els.userCard.innerHTML = `<div class="uc-banner"></div><div class="uc-body">
      <div class="uc-avatar"><img class="avatar" src="${esc(m.avatar)}" alt="" width="84" height="84"><span class="status-dot${state.online.has(m.id) ? ' online' : ''}"></span></div>
      <div class="uc-name">${esc(m.username)}${adminTag(m)}</div>
      ${levelInfo(m.level) ? `<div class="uc-level"><span class="mono">Entrepreneur level</span><strong>${esc(levelText(m.level))}</strong><span class="uc-level-hint">${esc(levelInfo(m.level).hint)}</span></div>` : ''}
      <div class="uc-meta mono">Member since ${esc(since)}${state.online.has(m.id) ? ' · Online' : ''}</div>
      <div class="uc-actions">${isMe
        ? `<a class="btn btn-ghost" href="/setup?back=${encodeURIComponent(sectionUrl())}">Edit profile</a>`
        : `<button class="btn btn-primary" data-message-user="${esc(m.id)}">Message</button>${state.section === 'chat' ? `<button class="btn btn-ghost" data-mention="${esc(m.username)}">Mention</button>` : ''}`}</div>
      ${isMe ? '' : '<div class="uc-friend" id="uc-friend"></div>'}
    </div>`;
    els.userCard.dataset.user = m.id;
    if (!isMe) refreshUserCardFriend(m.id);
    els.userCard.hidden = false;
    placePopover(els.userCard, anchor, 'beside');
    userCardAnchor = anchor;
  }
  let userCardAnchor = null;

  // ---------- friends ----------
  const ICON_ADD_FRIEND = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="8" r="3.5"/><path d="M3.5 20a6.5 6.5 0 0 1 11-4.7M19 14v6M16 17h6"/></svg>';
  const ICON_FRIENDS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="8" r="3.5"/><path d="M3.5 20a6.5 6.5 0 0 1 13 0M16 11l2 2 4-4"/></svg>';

  function setFriends(data) {
    state.friends = {
      friends: new Set(data?.friends || []),
      incoming: new Set(data?.incoming || []),
      outgoing: new Set(data?.outgoing || [])
    };
  }
  const friendStatus = (id) => (state.friends.friends.has(id) ? 'friends'
    : state.friends.incoming.has(id) ? 'incoming'
      : state.friends.outgoing.has(id) ? 'outgoing' : 'none');

  function friendAction(event, userId, done) {
    socket.timeout(10000).emit(event, { userId }, (err, res) => {
      if (err || res?.error) toast(res?.error || 'Couldn’t reach the server. Try again.');
      else done?.();
    });
  }

  // The friend row on a member card follows the current state.
  function refreshUserCardFriend(userId) {
    const box = $('#uc-friend');
    if (!box) return;
    const id = esc(userId);
    box.innerHTML = {
      friends: `<button class="btn btn-ghost uc-friend-btn is-friend" data-friend="remove" data-user-id="${id}" title="Remove friend">${ICON_FRIENDS}<span>Friends</span></button>`,
      incoming: `<button class="btn btn-primary uc-friend-btn" data-friend="accept" data-user-id="${id}">${ICON_FRIENDS}<span>Accept friend request</span></button>
                 <button class="text-link uc-friend-decline" data-friend="decline" data-user-id="${id}">Decline</button>`,
      outgoing: `<button class="btn btn-ghost uc-friend-btn" data-friend="cancel" data-user-id="${id}" title="Cancel request">${ICON_ADD_FRIEND}<span>Request sent · Cancel</span></button>`,
      none: `<button class="btn btn-ghost uc-friend-btn" data-friend="add" data-user-id="${id}">${ICON_ADD_FRIEND}<span>Add friend</span></button>`
    }[friendStatus(userId)];
  }

  async function handleFriendButton(btn) {
    const userId = btn.dataset.userId;
    const name = member(userId).username;
    const kind = btn.dataset.friend;
    if (kind === 'add') return friendAction('friend:request', userId, () => toast(`Friend request sent to ${name}.`));
    if (kind === 'accept') return friendAction('friend:accept', userId, () => toast(`You and ${name} are friends now.`));
    if (kind === 'decline' || kind === 'cancel') return friendAction('friend:remove', userId);
    if (kind === 'remove') {
      const ok = await confirmAction(`Remove ${name} as a friend?`, 'You can still message each other. You can add them again any time.', 'Remove');
      if (ok) friendAction('friend:remove', userId);
    }
  }

  const friendsDialog = $('#friends-dialog');
  let friendsTab = 'friends';

  function friendRowHtml(id, actions) {
    const m = member(id);
    const lvl = levelInfo(m.level);
    return `<li class="friend-row">
      <button class="friend-who" type="button" data-user="${esc(m.id)}">
        <span class="friend-avatar"><img class="avatar" src="${esc(m.avatar)}" alt="" width="40" height="40"><span class="status-dot${state.online.has(m.id) ? ' online' : ''}"></span></span>
        <span class="friend-name"><strong><span class="name-text">${esc(m.username)}</span>${adminTag(m)}</strong>${lvl ? `<span>${esc(lvl.icon)} ${esc(lvl.label)}</span>` : ''}</span>
      </button>
      <div class="friend-actions">${actions}</div>
    </li>`;
  }

  function renderFriends() {
    const f = state.friends;
    const byName = (a, b) => member(a).username.localeCompare(member(b).username);
    $('#friends-count').textContent = f.friends.size ? `(${f.friends.size})` : '';
    $('#requests-count').textContent = f.incoming.size ? `(${f.incoming.size})` : '';
    for (const tab of friendsDialog.querySelectorAll('[data-friends-tab]')) {
      tab.setAttribute('aria-selected', String(tab.dataset.friendsTab === friendsTab));
    }
    const list = $('#friends-list');
    let html = '';
    let empty = '';
    if (friendsTab === 'friends') {
      html = [...f.friends].sort(byName).map((id) => friendRowHtml(id,
        `<button class="btn btn-primary" type="button" data-message-user="${esc(id)}">Message</button>
         <button class="icon-btn small" type="button" data-friend="remove" data-user-id="${esc(id)}" aria-label="Remove ${esc(member(id).username)} as a friend" title="Remove friend">
           <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>`)).join('');
      empty = 'No friends yet. Tap someone’s name or picture anywhere in the app and choose “Add friend”.';
    } else {
      const incoming = [...f.incoming].sort(byName).map((id) => friendRowHtml(id,
        `<button class="btn btn-primary" type="button" data-friend="accept" data-user-id="${esc(id)}">Accept</button>
         <button class="btn btn-ghost" type="button" data-friend="decline" data-user-id="${esc(id)}">Decline</button>`)).join('');
      const outgoing = [...f.outgoing].sort(byName).map((id) => friendRowHtml(id,
        `<span class="friend-pending mono">Sent</span>
         <button class="btn btn-ghost" type="button" data-friend="cancel" data-user-id="${esc(id)}">Cancel</button>`)).join('');
      html = (incoming ? `<li class="friends-label mono">Waiting for you</li>${incoming}` : '')
        + (outgoing ? `<li class="friends-label mono">You sent</li>${outgoing}` : '');
      empty = 'No friend requests right now.';
    }
    list.innerHTML = html;
    $('#friends-empty').textContent = empty;
    $('#friends-empty').hidden = Boolean(html);
  }

  function openFriends(tab) {
    closeFloating();
    friendsTab = tab || (state.friends.incoming.size ? 'requests' : 'friends');
    renderFriends();
    friendsDialog.showModal();
  }
  $('#open-friends').addEventListener('click', () => openFriends());
  $('#friends-close').addEventListener('click', () => friendsDialog.close());
  friendsDialog.addEventListener('click', (e) => {
    if (e.target === friendsDialog) return friendsDialog.close();
    const tab = e.target.closest('[data-friends-tab]');
    if (tab) { friendsTab = tab.dataset.friendsTab; renderFriends(); return; }
    const fb = e.target.closest('[data-friend]');
    if (fb) return handleFriendButton(fb);
    const dm = e.target.closest('[data-message-user]');
    if (dm) {
      friendsDialog.close();
      showSection('messages', { dmWith: dm.dataset.messageUser });
      return;
    }
    const who = e.target.closest('[data-user]');
    if (who) { friendsDialog.close(); openUserCard(who.dataset.user, $('#profile-btn')); }
  });

  els.userCard.addEventListener('click', (e) => {
    const fb = e.target.closest('[data-friend]');
    if (fb) { handleFriendButton(fb); return; }
    const dm = e.target.closest('[data-message-user]');
    if (dm) {
      closeFloating();
      if (narrow.matches) setPanel('none');
      showSection('messages', { dmWith: dm.dataset.messageUser });
      return;
    }
    const btn = e.target.closest('[data-mention]');
    if (!btn) return;
    closeFloating();
    if (narrow.matches) setPanel('none');
    const before = els.input.value && !/\s$/.test(els.input.value) ? ' ' : '';
    insertAtCursor(`${before}@${btn.dataset.mention} `);
  });

  $('#panel-members').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-user]');
    if (btn) openUserCard(btn.dataset.user, btn);
  });

  const lightbox = $('#lightbox');
  function openLightbox(src, alt) {
    $('#lightbox-img').src = src;
    $('#lightbox-img').alt = alt || '';
    $('#lightbox-open').href = src;
    lightbox.showModal();
  }
  $('#lightbox-close').addEventListener('click', () => lightbox.close());
  lightbox.addEventListener('click', (e) => { if (e.target === lightbox) lightbox.close(); });

  // ======================================================================
  // Top bar: panel, search, invite, profile menu, mobile sidebar
  // ======================================================================
  function setPanel(mode) {
    state.panel = mode;
    app.dataset.panel = mode;
    $('#panel-members').hidden = mode === 'search';
    $('#panel-search').hidden = mode !== 'search';
    $('#toggle-members').setAttribute('aria-pressed', String(mode === 'members'));
    $('#panel').setAttribute('aria-label', mode === 'search' ? 'Search' : 'Members');
    syncScrim();
  }

  function syncScrim() {
    const overlayPanel = narrow.matches && state.panel !== 'none';
    els.scrim.hidden = !(overlayPanel || app.classList.contains('sidebar-open'));
  }

  $('#toggle-members').addEventListener('click', () => setPanel(state.panel === 'members' ? 'none' : 'members'));
  narrow.addEventListener('change', () => setPanel(narrow.matches ? 'none' : 'members'));

  function openSearch() {
    closeSidebar();
    setPanel('search');
    const input = $('#search-input');
    input.focus();
    input.select();
  }
  $('#open-search').addEventListener('click', openSearch);
  $('#close-search').addEventListener('click', () => setPanel(narrow.matches ? 'none' : 'members'));

  let searchTimer;
  let searchSeq = 0;
  async function runSearch() {
    const q = $('#search-input').value.trim();
    const out = $('#search-results');
    const mine = ++searchSeq;
    if (q.length < 2) { out.innerHTML = '<div class="search-empty">Type at least 2 characters.</div>'; return; }
    out.innerHTML = '<div class="search-empty"><span class="spinner" style="display:inline-block"></span></div>';
    try {
      const res = await fetch(`/api/search?room=${encodeURIComponent(state.room)}&q=${encodeURIComponent(q)}`).then((r) => r.json());
      if (mine !== searchSeq) return;
      const results = res.messages || [];
      if (!results.length) { out.innerHTML = `<div class="search-empty">No messages match “${esc(q)}”.</div>`; return; }
      const needle = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
      out.innerHTML = `<div class="side-label mono" style="margin-top:4px">${results.length}${results.length === 50 ? '+' : ''} result${results.length === 1 ? '' : 's'}</div>` +
        results.map((m) => {
          const a = member(m.userId);
          const text = esc(m.text.length > 300 ? m.text.slice(0, 300) + '…' : m.text).replace(needle, '<mark>$1</mark>');
          return `<button class="result" data-jump="${m.id}"><div class="result-meta"><img class="avatar" src="${esc(a.avatar)}" alt="" width="20" height="20"><strong>${esc(a.username)}</strong><span>${stamp(m.createdAt)}</span></div><div class="result-text">${text}</div></button>`;
        }).join('');
    } catch {
      if (mine === searchSeq) out.innerHTML = '<div class="search-empty">Search failed. Try again.</div>';
    }
  }
  $('#search-input').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 300); });
  $('#search-form').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(searchTimer); runSearch(); });

  $('#search-results').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-jump]');
    if (!btn) return;
    const id = Number(btn.dataset.jump);
    let tries = 0;
    while (!state.messages.some((m) => m.id === id) && state.hasMore && tries++ < 40) await loadOlder();
    const node = $(`.msg[data-id="${id}"]`, els.messages);
    if (!node) { toast('Couldn’t find that message anymore.'); return; }
    if (narrow.matches) setPanel('none');
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.remove('flash');
    void node.offsetWidth;
    node.classList.add('flash');
  });

  $('#invite').addEventListener('click', async () => {
    const link = location.origin;
    try {
      await navigator.clipboard.writeText(link);
      toast('Invite link copied. Send it to a friend who’s building something.');
    } catch {
      toast(`Share this link: ${link}`);
    }
  });

  function toggleDropdown(open) {
    const show = open ?? els.dropdown.hidden;
    if (show) closeFloating();
    els.dropdown.hidden = !show;
    els.profileBtn.setAttribute('aria-expanded', String(show));
    if (show) els.dropdown.querySelector('[role="menuitem"]').focus();
  }
  els.profileBtn.addEventListener('click', () => toggleDropdown());
  els.dropdown.addEventListener('keydown', (e) => {
    const items = [...els.dropdown.querySelectorAll('[role="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  });

  // ---------------------------------------------------------------- change password
  const passwordDialog = $('#password-dialog');
  const passwordForm = $('#password-form');
  const pwFields = { current: $('#pw-current'), password: $('#pw-new') };
  const pwErrors = { current: $('#pw-current-err'), password: $('#pw-new-err') };
  function setPwError(key, msg) {
    pwErrors[key].textContent = msg || '';
    pwFields[key].setAttribute('aria-invalid', msg ? 'true' : 'false');
  }
  function resetPasswordForm() {
    passwordForm.reset();
    for (const key of Object.keys(pwFields)) {
      setPwError(key, '');
      pwFields[key].type = 'password';
    }
    for (const btn of passwordForm.querySelectorAll('[data-toggle-password]')) {
      btn.setAttribute('aria-label', 'Show password');
      btn.style.color = '';
    }
    $('#pw-error').textContent = '';
  }
  $('#open-password').addEventListener('click', () => {
    closeFloating();
    resetPasswordForm();
    $('#pw-username').value = state.me?.email || ''; // lets password managers update the right login
    passwordDialog.showModal();
    pwFields.current.focus();
  });
  $('#password-close').addEventListener('click', () => passwordDialog.close());
  $('#pw-cancel').addEventListener('click', () => passwordDialog.close());
  passwordDialog.addEventListener('click', (e) => { if (e.target === passwordDialog) passwordDialog.close(); });
  for (const key of Object.keys(pwFields)) pwFields[key].addEventListener('input', () => setPwError(key, ''));
  for (const btn of passwordForm.querySelectorAll('[data-toggle-password]')) {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      btn.style.color = showing ? '' : 'var(--accent)';
    });
  }

  async function postJson(url, body) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { ok: res.ok, data: await res.json().catch(() => ({})) };
    } catch {
      return { ok: false, data: { error: 'Can’t reach the server. Check your connection and try again.' } };
    }
  }

  passwordForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#pw-error').textContent = '';
    const current = pwFields.current.value;
    const password = pwFields.password.value;
    if (!current) { setPwError('current', 'Enter your current password.'); pwFields.current.focus(); return; }
    if (password.length < 8) { setPwError('password', 'Use at least 8 characters.'); pwFields.password.focus(); return; }
    const btn = $('#pw-submit');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const { ok, data } = await postJson('/api/password', { current, password });
    btn.disabled = false;
    btn.textContent = 'Change password';
    if (ok) {
      passwordDialog.close();
      resetPasswordForm();
      toast('Password changed. You’ve been logged out on your other devices.');
      return;
    }
    const errs = data.errors || {};
    for (const key of Object.keys(pwFields)) if (errs[key]) setPwError(key, errs[key]);
    if (errs.current) pwFields.current.focus();
    else if (errs.password) pwFields.password.focus();
    else $('#pw-error').textContent = data.error || 'Something went wrong. Try again.';
  });

  // Forgot the current one: get a reset link sent to the account's email.
  $('#pw-forgot').addEventListener('click', async () => {
    const email = state.me?.email;
    if (!email) return;
    const { ok, data } = await postJson('/api/password/forgot', { email });
    if (!ok) { $('#pw-error').textContent = data.error || 'Something went wrong. Try again.'; return; }
    passwordDialog.close();
    toast(data.emailed
      ? `We’ve emailed a reset link to ${email}. It works for an hour.`
      : 'We’ve let an admin know. They’ll email you a link to set a new password.');
  });

  $('#logout').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' }).catch(() => {});
    location.href = '/';
  });

  function closeSidebar() {
    app.classList.remove('sidebar-open');
    $('#open-sidebar').setAttribute('aria-expanded', 'false');
    syncScrim();
  }
  $('#open-sidebar').addEventListener('click', () => {
    app.classList.add('sidebar-open');
    $('#open-sidebar').setAttribute('aria-expanded', 'true');
    syncScrim();
  });
  els.scrim.addEventListener('click', () => {
    closeSidebar();
    if (narrow.matches) setPanel('none');
  });

  // ======================================================================
  // Closing floating things
  // ======================================================================
  function closeFloating() {
    closePicker();
    closeAttachMenu();
    closeLinkBox();
    els.userCard.hidden = true;
    userCardAnchor = null;
    if (!els.dropdown.hidden) { els.dropdown.hidden = true; els.profileBtn.setAttribute('aria-expanded', 'false'); }
  }

  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    if (!els.picker.hidden && !els.picker.contains(t) && !picker.anchor?.contains(t)) closePicker();
    if (!els.userCard.hidden && !els.userCard.contains(t) && !userCardAnchor?.contains(t)) { els.userCard.hidden = true; userCardAnchor = null; }
    if (!els.dropdown.hidden && !els.dropdown.contains(t) && !els.profileBtn.contains(t)) toggleDropdown(false);
    if (!attachMenu.hidden && !attachMenu.contains(t) && !attachBtn.contains(t)) closeAttachMenu();
    if (!linkPopover.hidden && !linkPopover.contains(t) && !attachBtn.contains(t)) closeLinkBox();
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { if (roomVisible()) { e.preventDefault(); openSearch(); } return; }
    if (e.key !== 'Escape') return;
    if (!requestPop.hidden) {
      closeRequestPop(true);
    } else if (!attachMenu.hidden || !linkPopover.hidden) {
      closeFloating();
      attachBtn.focus();
    } else if (!els.picker.hidden || !els.userCard.hidden || !els.dropdown.hidden) {
      const returnTo = !els.dropdown.hidden ? els.profileBtn : picker.anchor?.id === 'emoji-btn' ? els.input : null;
      closeFloating();
      returnTo?.focus();
    } else if (app.classList.contains('sidebar-open')) {
      closeSidebar();
    } else if (state.panel === 'search') {
      setPanel(narrow.matches ? 'none' : 'members');
      els.input.focus();
    }
  });

  window.addEventListener('resize', closeFloating);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (state.stick) { state.unread = 0; updateTitle(); }
    markDmRead();
  });

  // Typing anywhere jumps into the composer, like Discord.
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    if (!roomVisible() || els.composer.hidden) return;
    const a = document.activeElement;
    if (a && (a.matches('input, textarea, select, [contenteditable]') || a.closest('dialog, .emoji-picker'))) return;
    els.input.focus();
  });

  setPanel(state.panel);
  updateSend();

  // Shared with forum.js
  window.MindsApp = {
    socket, state, hooks, esc, member, levelInfo, levelTag, adminTag, stamp, shortTime, renderText, fmtSize, toast,
    confirmAction, openUserCard, openLightbox, closeFloating, showSection, friendStatus, updateTitle,
    IMAGE_TYPES, VIDEO_TYPES
  };
})();
