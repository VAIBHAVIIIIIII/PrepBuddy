'use strict';
const app = document.getElementById('app');
const state = { user: null, workspaces: [], templates: [], showAnswers: false,
  institute: null, licence: null, hostInstitute: false, locked: null };
const INSTITUTE_KEY = 'paperdesk-institute';

// What /api/me and /api/login say about the institute and its subscription.
function takeSession(data) {
  state.user = data.user || null;
  state.institute = data.institute || null;
  state.licence = data.licence || null;
  state.hostInstitute = !!data.host_institute;
  state.locked = data.locked || null;
}

/* ---------- small helpers ---------- */
function toast(message, bad) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, message);
  document.body.append(t);
  setTimeout(() => t.remove(), bad ? 6500 : 3500);
}

async function attempt(fn) {
  try { return await fn(); } catch (e) {
    if (e.code === 'locked') { state.user = null; state.locked = e.message; render(); } else if (e.status === 401) { state.user = null; render(); } else toast(e.message, true);
  }
}

function openDialog(title, content) {
  const dlg = h('dialog', {},
    h('div', { class: 'row spread', style: 'margin-bottom:1rem' }, h('h2', {}, title),
      h('button', { class: 'btn small', type: 'button', onclick: () => dlg.close() }, 'Close')),
    content);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

function field(label, input, hint) {
  return h('div', { class: 'field' }, h('label', {}, label), input, hint ? h('div', { class: 'hint' }, hint) : null);
}

function chip(text, cls) { return h('span', { class: 'chip ' + (cls || '') }, text); }

async function loadMeta() {
  state.templates = (await api('GET', '/api/templates')).templates;
  await refreshWorkspaces();
}
const EXAM_SHORT = { JEE_MAIN: 'JEE Main', JEE_ADV: 'JEE Advanced', MHT_CET: 'MHT CET', NEET: 'NEET' };

// The workspace's topics as <optgroup>s by chapter. Only topics that can take questions are offered; `keep` (a
// question's current topic) is listed even when it is no longer offered. Unsorted is listed only when asked for.
function topicOptions(ws, opts) {
  const { keep, unsorted } = opts || {};
  const groups = new Map();
  ws.topics.forEach((t) => {
    if (t.id !== keep && (!t.active || (t.kind === 'unsorted' && !unsorted))) return;
    const label = t.kind === 'unsorted' ? 'Not sorted yet' : (t.chapter || (t.kind === 'custom' ? 'Your own topics' : 'Other'));
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(t);
  });
  return [...groups].map(([label, ts]) => h('optgroup', { label }, ts.map((t) =>
    h('option', { value: t.id }, t.name + (t.active ? '' : ' (not in your exams)')))));
}

function topicName(ws, id) { const t = ws.topics.find((x) => x.id === id); return t ? t.name : ''; }

async function refreshWorkspaces() {
  state.workspaces = (await api('GET', '/api/workspaces')).workspaces;
}

function themeButton() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
  return h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label,
    onclick: (ev) => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      setTheme(next);
      ev.currentTarget.replaceWith(themeButton());
    } }, dark ? '\u2600' : '\u263e');
}

function shell(...content) {
  const u = state.user;
  return [
    h('div', { class: 'top' }, h('div', { class: 'top-in' },
      h('a', { class: 'brand', href: '#/' }, 'Paper Desk'),
      state.institute && u ? h('span', { class: 'inst' }, state.institute.name) : null,
      u ? h('span', { class: 'who' }, u.name + (u.role === 'admin' ? ' (admin)' : '')) : null,
      u ? h('button', { type: 'button', class: 'notes-btn', onclick: notesDialog, 'aria-label': `Notifications, ${u.unread || 0} unread` },
        'Notifications', u.unread ? h('span', { class: 'count' }, u.unread > 99 ? '99+' : String(u.unread)) : null) : null,
      u ? h('button', { type: 'button', onclick: accountDialog }, 'Account') : null,
      u ? h('button', { type: 'button', onclick: logout }, 'Sign out') : null,
      themeButton())),
    h('main', {}, u ? licenceBanner() : null, content),
  ];
}

// The in-app notification list: reminders, new exams, submissions. Opening it marks everything read.
async function notesDialog() {
  const res = await attempt(() => api('GET', '/api/notifications'));
  if (!res) return;
  const when = (t) => new Date(t * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  const dlg = openDialog('Notifications', res.items.length ? h('ul', { class: 'notes' }, res.items.map((n) => h('li', { class: n.read_at ? '' : 'unread' },
    h('div', { class: 'row spread' }, h('strong', {}, n.title), h('span', { class: 'small muted' }, when(n.created_at))),
    n.body ? h('div', { class: 'small' }, n.body) : null,
    n.link ? h('a', { class: 'small', href: n.link, onclick: () => dlg.close() }, 'Open') : null)))
    : h('p', { class: 'muted' }, 'Nothing yet. Exam reminders and submissions appear here.'));
  if (res.unread) {
    const r = await attempt(() => api('POST', '/api/notifications/read', {}));
    if (r) { state.user.unread = r.unread; document.querySelectorAll('.notes-btn .count').forEach((c) => c.remove()); }
  }
}

// The server decides what is allowed; this only tells people why and when.
function licenceBanner() {
  const l = state.licence;
  if (!l) return null;
  const who = state.user.role === 'admin' ? 'Please renew' : 'Please ask your institute admin to renew';
  if (l.state === 'read_only') {
    return h('div', { class: 'banner warn licence', role: 'status' },
      `The subscription ended on ${l.valid_until}. Until ${l.read_only_until} you can view and export your questions and papers, `
      + `but not add questions or make papers. ${who}.`);
  }
  if (l.renewal_banner) {
    const when = l.days_left > 1 ? `in ${l.days_left} days` : l.days_left === 1 ? 'tomorrow' : l.days_left === 0 ? 'today' : 'already';
    return h('div', { class: 'banner licence', role: 'status' },
      `The subscription ends ${when} (${l.valid_until}). ${who} to keep making papers.`);
  }
  return null;
}
function mount(...nodes) { app.replaceChildren(...nodes.flat()); window.scrollTo(0, 0); }

async function logout() {
  await attempt(() => api('POST', '/api/logout'));
  state.user = null; state.licence = null;
  location.hash = '#/';
  render();
}

function passwordDialog() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const nw = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div', { class: 'error', role: 'alert' });
  const form = h('form', { onsubmit: async (ev) => {
    ev.preventDefault();
    try {
      await api('POST', '/api/password', { current: cur.value, new: nw.value });
      dlg.close(); toast('Password changed. Other devices are signed out.');
    } catch (e) { err.textContent = e.message; }
  } }, field('Current password', cur), field('New password', nw, 'At least 8 characters.'), err,
  h('button', { class: 'btn primary', type: 'submit' }, 'Change password'));
  const dlg = openDialog('Change password', form);
}

/* ---------- the installable app (phase 7) ---------- */
const pwa = { prompt: null };
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

if ('serviceWorker' in navigator) {
  // the service worker keeps only the app's own files (never questions or papers), so it opens fast and installs
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {  // a new version: show it once
    if (hadController && !reloading) { reloading = true; location.reload(); }
  });
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => { /* works without it */ }); });
}
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pwa.prompt = e; document.querySelectorAll('.install-btn').forEach((b) => { b.hidden = false; }); });
window.addEventListener('appinstalled', () => { pwa.prompt = null; document.querySelectorAll('.install-btn').forEach((b) => { b.hidden = true; }); });

async function installApp() {
  if (!pwa.prompt) return;
  pwa.prompt.prompt();
  const choice = await pwa.prompt.userChoice.catch(() => null);
  pwa.prompt = null;
  document.querySelectorAll('.install-btn').forEach((b) => { b.hidden = true; });
  if (choice && choice.outcome === 'accepted') toast('Paper Desk is on your home screen.');
}

function installNode() {
  if (isStandalone()) return h('p', { class: 'small muted' }, 'You are using the installed app.');
  if (isIOS()) {
    return h('p', { class: 'small' }, 'On iPhone or iPad: tap Share, then "Add to Home Screen". Open Paper Desk from the home screen to get reminders.');
  }
  return h('div', { class: 'stack', style: 'gap:.3rem' },
    h('button', { class: 'btn small install-btn', type: 'button', hidden: !pwa.prompt, onclick: installApp }, 'Install the app'),
    h('p', { class: 'small muted' }, pwa.prompt ? 'Adds Paper Desk to your home screen, like an app.' : 'In Chrome, use the menu and "Install app" or "Add to Home screen".'));
}

const b64uToBytes = (s) => {
  const raw = atob((s + '==='.slice((s.length + 3) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

// Web push on this device. Needs HTTPS (or localhost), and on iPhone the app installed to the home screen.
async function pushNode() {
  const box = h('div', { class: 'stack', style: 'gap:.3rem' });
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!supported) {
    put(box, h('p', { class: 'small muted' }, isIOS() && !isStandalone()
      ? 'Install the app to your home screen first; iPhone only sends reminders to installed apps.'
      : 'This browser cannot show reminders as phone notifications. You still get them here and by e-mail.'));
    return box;
  }
  const key = await api('GET', '/api/push/key').catch(() => ({ enabled: false }));
  if (!key.enabled) { put(box, h('p', { class: 'small muted' }, 'Phone notifications are not set up on this server yet. Reminders still appear here and by e-mail.')); return box; }
  const reg = await navigator.serviceWorker.ready;
  async function paint() {
    const sub = await reg.pushManager.getSubscription();
    if (Notification.permission === 'denied') {
      put(box, h('p', { class: 'small' }, 'Notifications are blocked for Paper Desk. Allow them in the browser\'s site settings, then come back here.'));
      return;
    }
    put(box, sub
      ? [h('p', { class: 'small' }, 'Reminders come to this device as notifications.'),
        h('button', { class: 'btn small', type: 'button', onclick: async () => {
          await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => null);
          await sub.unsubscribe(); paint();
        } }, 'Turn off on this device')]
      : [h('p', { class: 'small muted' }, 'Get exam reminders on this device even when Paper Desk is closed.'),
        h('button', { class: 'btn small primary', type: 'button', onclick: async () => {
          try {
            if (await Notification.requestPermission() !== 'granted') return paint();
            const made = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key.public_key) });
            await api('POST', '/api/push/subscribe', { subscription: made.toJSON() });
            toast('Notifications are on for this device.');
          } catch (e) { toast(e.message || 'Notifications could not be turned on.', true); }
          paint();
        } }, 'Turn on notifications')]);
  }
  await paint();
  return box;
}

function deviceList(list, onRevoke) {
  const when = (t) => new Date(t * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  if (!list.length) return h('p', { class: 'small muted' }, 'No device is remembered.');
  return h('ul', { class: 'notes' }, list.map((d) => h('li', {},
    h('div', { class: 'row spread' }, h('strong', {}, d.name + (d.this_device ? ' (this one)' : '')),
      h('button', { class: 'btn small', type: 'button', onclick: () => onRevoke(d) }, 'Sign out')),
    h('div', { class: 'small muted' }, `Last used ${when(d.last_used_at)}, since ${when(d.created_at)}`))));
}

async function accountDialog() {
  const devBox = h('div');
  async function paintDevices() {
    const res = await attempt(() => api('GET', '/api/my/devices'));
    if (!res) return;
    put(devBox, deviceList(res.devices, async (d) => {
      if (!await attempt(() => api('DELETE', '/api/my/devices/' + d.id))) return;
      toast(d.this_device ? 'This device will ask for your password when today\'s sign-in ends.' : 'That device is signed out.');
      paintDevices();
    }));
  }
  const pushBox = h('div', {}, h('p', { class: 'small muted' }, 'Checking\u2026'));
  openDialog('Account', h('div', { class: 'stack' },
    h('section', { class: 'stack', style: 'gap:.4rem' }, h('h3', {}, 'App'), installNode()),
    h('section', { class: 'stack', style: 'gap:.4rem' }, h('h3', {}, 'Reminders on this device'), pushBox),
    h('section', { class: 'stack', style: 'gap:.4rem' }, h('h3', {}, 'Devices that stay signed in'),
      h('p', { class: 'small muted', style: 'margin:0' }, 'Devices where you ticked "Keep me signed in". Sign out any you do not recognise; a new password signs out all of them.'),
      devBox),
    h('section', { class: 'stack', style: 'gap:.4rem' }, h('h3', {}, 'Password'),
      h('div', {}, h('button', { class: 'btn small', type: 'button', onclick: passwordDialog }, 'Change password')))));
  paintDevices();
  pushNode().then((n) => put(pushBox, n)).catch(() => put(pushBox, h('p', { class: 'small muted' }, 'Notifications are not available here.')));
}

/* ---------- sign in ---------- */
function viewLogin() {
  let saved = '';
  try { saved = localStorage.getItem(INSTITUTE_KEY) || ''; } catch (e) { /* storage blocked */ }
  // On an institute's own address (code.example.com) the server already knows the institute.
  const code = state.hostInstitute ? null : h('input', { type: 'text', autocomplete: 'organization', required: true,
    autocapitalize: 'none', spellcheck: 'false', value: saved, placeholder: 'e.g. sunrise' });
  const user = h('input', { type: 'text', autocomplete: 'username', required: true, autocapitalize: 'none' });
  const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const keep = h('input', { type: 'checkbox', checked: isStandalone() });  // the installed app usually stays signed in
  const err = h('div', { class: 'error', role: 'alert' });
  const lockedNote = state.locked ? h('div', { class: 'banner warn', role: 'alert', style: 'margin-bottom:1rem' }, state.locked) : null;
  const form = h('form', { class: 'card login', onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    const body = { username: user.value, password: pass.value, keep: keep.checked };
    if (code) body.institute = code.value.trim().toLowerCase();
    try {
      takeSession(await api('POST', '/api/login', body));
      if (code) { try { localStorage.setItem(INSTITUTE_KEY, body.institute); } catch (e) { /* storage blocked */ } }
      await loadMeta();
      location.hash = '#/';
      render();
    } catch (e) {
      if (e.code === 'locked') { state.locked = e.message; return viewLogin(); }
      err.textContent = e.message;
    }
  } }, h('h1', {}, 'Sign in'),
  h('p', { class: 'muted' }, state.institute ? state.institute.name : 'Use the account your institute admin created for you.'),
  lockedNote,
  code ? field('Institute code', code, 'Your institute admin can tell you this.') : null,
  field('Username', user), field('Password', pass),
  h('label', { class: 'check', style: 'margin:.2rem 0 .8rem' }, keep, ' Keep me signed in on this device'),
  h('p', { class: 'hint', style: 'margin-top:-.5rem' }, 'Only on your own phone or computer. You stay signed in for up to 60 days of not using it.'),
  err, h('button', { class: 'btn primary', type: 'submit' }, 'Sign in'));
  const art = h('div', { class: 'login-art' },
    h('img', { src: '/mosaic.svg', alt: '', width: '400', height: '244' }),
    h('div', {}, h('h2', {}, 'Build your papers'),
      h('p', {}, 'Question banks, exam papers and reminders for your institute, in one place.')));
  mount(shell(h('div', { class: 'login-wrap' }, art, form)));
  (code && !code.value ? code : user).focus();
}

/* ---------- router ---------- */
async function render() {
  if (!state.user) return viewLogin();
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  try {
    if (parts[0] === 'paper') return await viewPaper(Number(parts[1]));
    if (parts[0] === 'exam' && state.user.role === 'admin') return await viewPaper(null, Number(parts[1]));
    if (state.user.role === 'admin') return await viewAdmin(parts[0] === 'admin' ? parts[1] || 'workspaces' : 'workspaces', parts[2]);
    if (parts[0] === 'ws') return await viewWorkspace(Number(parts[1]), parts[2] || 'home', parts[3]);
    return viewHome();
  } catch (e) {
    if (e.code === 'locked') { state.user = null; state.locked = e.message; return viewLogin(); }
    if (e.status === 401) { state.user = null; return viewLogin(); }
    mount(shell(h('div', { class: 'card' }, h('h2', {}, 'This page could not load'), h('p', {}, e.message),
      h('a', { class: 'btn', href: '#/' }, 'Back to start'))));
  }
}
window.addEventListener('hashchange', render);

/* ---------- teacher home ---------- */
function examDay(e) {
  return e.days_left > 1 ? `in ${e.days_left} days` : e.days_left === 1 ? 'tomorrow' : e.days_left === 0 ? 'today' : `${-e.days_left} days ago`;
}

function myExamsCard(sections) {
  if (!sections.length) return null;
  return h('div', { class: 'card stack', style: 'margin-top:1rem' }, h('h2', {}, 'Your exams'),
    h('ul', { class: 'exam-list' }, sections.map((s) => h('li', {},
      h('div', { class: 'grow' }, h('strong', {}, s.exam), h('span', { class: 'muted' }, ` ${s.subject}, ${s.batch}`),
        h('div', { class: 'small muted' }, `${s.exam_date} (${examDay(s)}), format ${s.template}${s.preset ? ' (' + s.preset + ')' : ''}`)),
      s.submitted ? chip('Submitted', 'final')
        : h('span', { class: 'row' }, chip(s.days_left < 0 ? 'Missed' : 'Not submitted', s.days_left <= 1 ? 'warn' : 'set_aside'),
          s.drafts ? chip(`${s.drafts} draft${s.drafts === 1 ? '' : 's'}`) : null,
          h('a', { class: 'btn small primary', href: `#/ws/${s.workspace_id}/generate/${s.id}` }, 'Make paper'))))),
    h('p', { class: 'hint' }, 'Make the paper for an exam from here, then finalize it: finalizing submits it to your admin.'));
}

async function viewHome() {
  const list = state.workspaces;
  const mine = await api('GET', '/api/my/exams').catch(() => ({ sections: [] }));
  mount(shell(
    myExamsCard(mine.sections),
    h('h1', { style: 'margin-top:1.2rem' }, 'Your workspaces'),
    h('p', { class: 'muted' }, 'A workspace is one subject for one batch. Its questions and papers belong to you alone.'),
    list.length ? h('div', { class: 'ws-cards', style: 'margin-top:1rem' }, list.map((w) => h('a', { class: 'card ws-card', href: '#/ws/' + w.id },
      h('div', { class: 'row spread' }, h('strong', {}, w.subject + ', ' + w.batch), h('span', { class: 'btn small' }, 'Open')),
      h('div', { class: 'small muted' }, `${w.counts.total} questions, ${w.papers} papers`),
      h('div', { class: 'row', style: 'gap:.4rem' },
        h('span', { class: 'n fresh', title: 'Fresh' }, w.counts.fresh), h('span', { class: 'small muted' }, 'fresh'),
        h('span', { class: 'n used', title: 'Used' }, w.counts.used), h('span', { class: 'small muted' }, 'used'),
        h('span', { class: 'n set_aside', title: 'Set aside' }, w.counts.set_aside), h('span', { class: 'small muted' }, 'set aside')))))
      : h('div', { class: 'card empty', style: 'margin-top:1rem' }, 'No workspace is assigned to you yet. Ask your admin to assign you a subject and batch.')));
}

/* ---------- workspace ---------- */
async function viewWorkspace(id, tab, extra) {
  const ws = state.workspaces.find((w) => w.id === id);
  if (!ws) {
    return mount(shell(h('div', { class: 'card' }, h('p', {}, 'That workspace is not assigned to you.'), h('a', { class: 'btn', href: '#/' }, 'Back'))));
  }
  const tabs = [['home', 'Home'], ['bank', 'View bank'], ['add', 'Add questions'], ['library', 'PYQ library'], ['generate', 'Make a paper'], ['papers', 'Papers']];
  const body = h('div');
  mount(shell(
    h('div', { class: 'crumbs' }, h('a', { href: '#/' }, 'Workspaces')),
    h('div', { class: 'row spread' }, h('h1', {}, ws.subject + ', ' + ws.batch),
      h('a', { class: 'btn small', href: `/api/ws/${id}/export`, download: '', title: 'Download this workspace\'s questions (JSON, CSV and figures)' }, 'Export my questions')),
    h('nav', { class: 'tabs', 'aria-label': 'Workspace sections' }, tabs.map(([key, label]) =>
      h('a', { href: '#/ws/' + id + '/' + key, 'aria-current': key === tab || (tab === 'review' && key === 'add') ? 'page' : null }, label))),
    body));
  const views = { home: tabHome, bank: tabBank, add: tabAdd, review: tabReview, library: tabLibrary, generate: tabGenerate, papers: tabPapers };
  await (views[tab] || tabHome)(ws, body, extra);
}

// The workspace's home: its exams, the latest reminders and the main actions. The bank itself loads only on "View bank".
async function tabHome(ws, body) {
  const [mine, notes] = await Promise.all([api('GET', '/api/my/exams').catch(() => ({ sections: [] })),
    api('GET', '/api/notifications').catch(() => ({ items: [] }))]);
  const sections = mine.sections.filter((s) => s.workspace_id === ws.id);
  const when = (t) => new Date(t * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  const recent = notes.items.slice(0, 4);
  body.append(h('div', { class: 'ws-home' },
    h('div', { class: 'action-grid' },
      h('a', { class: 'action primary', href: `#/ws/${ws.id}/generate` }, h('strong', {}, 'Make paper'), h('span', {}, `${ws.counts.fresh} fresh questions`)),
      h('a', { class: 'action', href: `#/ws/${ws.id}/add` }, h('strong', {}, 'Add questions'), h('span', {}, 'Camera, PDF, Word or typed')),
      h('a', { class: 'action', href: `#/ws/${ws.id}/bank` }, h('strong', {}, 'View bank'), h('span', {}, `${ws.counts.total} questions`)),
      h('a', { class: 'action', href: `#/ws/${ws.id}/papers` }, h('strong', {}, 'Papers'), h('span', {}, `${ws.papers} made`))),
    myExamsCard(sections) || h('div', { class: 'card stack', style: 'margin-top:1rem' }, h('h2', {}, 'Your exams'),
      h('p', { class: 'muted small', style: 'margin:0' }, 'No exam needs a paper from this workspace right now.')),
    h('div', { class: 'card stack', style: 'margin-top:1rem' },
      h('div', { class: 'row spread' }, h('h2', {}, 'Reminders'), h('button', { class: 'btn small', type: 'button', onclick: notesDialog }, 'See all')),
      recent.length ? h('ul', { class: 'notes' }, recent.map((n) => h('li', { class: n.read_at ? '' : 'unread' },
        h('strong', {}, n.title), h('span', { class: 'small muted' }, when(n.created_at))))) : h('p', { class: 'muted small', style: 'margin:0' }, 'No reminders.'))));
}

function statCell(t) {
  if (!t) return h('td', { class: 'muted' }, '-');
  return h('td', {}, h('span', { class: 'n fresh', title: 'Fresh' }, t.fresh), ' ',
    h('span', { class: 'n used', title: 'Used' }, t.used), ' ', h('span', { class: 'n set_aside', title: 'Set aside' }, t.set_aside));
}

async function tabBank(ws, body) {
  let stats = await api('GET', `/api/ws/${ws.id}/stats`);
  const filters = { topic: '', qtype: '', status: '', source: '', q: '' };
  const list = h('div');
  const more = h('button', { class: 'btn', type: 'button', hidden: true }, 'Show more');
  const count = h('span', { class: 'muted' });
  let offset = 0;
  let lastGroup = null; // the paragraph card that the next paragraph question joins

  let asked = 0;  // a newer filter wins over an older answer that arrives late
  async function load(reset) {
    const mineNo = ++asked;
    const qs = new URLSearchParams({ limit: 30, offset: reset ? 0 : offset });
    Object.entries(filters).forEach(([k, v]) => { if (v) qs.set(k, v); });
    const data = await attempt(() => api('GET', `/api/ws/${ws.id}/questions?${qs}`));
    if (!data || mineNo !== asked) return;
    if (reset) { offset = 0; lastGroup = null; list.replaceChildren(); }
    const rows = [];
    data.questions.forEach((q) => {
      const card = questionCard(ws, q, () => load(true));
      if (!q.passage_id) {
        lastGroup = null; list.append(card);
        if (q.topic_kind === 'unsorted') rows.push(sortRow(ws, q, card, afterSort));
        return;
      }
      if (!lastGroup || lastGroup.id !== q.passage_id) {
        lastGroup = passageCard(ws, q, () => load(true)); list.append(lastGroup.el);
        if (q.topic_kind === 'unsorted') rows.push(sortRow(ws, q, lastGroup.el, afterSort, lastGroup.el.querySelector('.q-meta')));
      }
      lastGroup.add(card);
    });
    if (rows.length) {
      api('GET', `/api/ws/${ws.id}/topic-suggestions?ids=${rows.map((r) => r.qid).join(',')}`)
        .then((res) => rows.forEach((r) => r.fill(res.suggestions[r.qid] || []))).catch(() => rows.forEach((r) => r.fill([])));
    }
    offset += data.questions.length;
    more.hidden = offset >= data.total;
    count.textContent = data.total + (data.total === 1 ? ' question' : ' questions');
    if (!data.total) list.replaceChildren(h('div', { class: 'card empty' }, 'No questions match. Add some on the "Add questions" tab.'));
  }
  more.onclick = () => load(false);

  const statsBox = h('div');
  function paintStats() {
    statsBox.replaceChildren(
      h('div', { class: 'legend', style: 'margin:.7rem 0 .8rem' },
        h('span', {}, h('span', { class: 'n fresh' }, 'n'), ' fresh: can be picked'),
        h('span', {}, h('span', { class: 'n used' }, 'n'), ' used: in a finished paper this round'),
        h('span', {}, h('span', { class: 'n set_aside' }, 'n'), ' set aside: you replaced it')),
      stats.topics.length ? h('div', { style: 'overflow-x:auto' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Topic', 'Single correct', 'Multiple correct', 'Numerical', 'Matrix match', 'Paragraphs'].map((t) => h('th', {}, t)))),
        h('tbody', {}, stats.topics.map((t) => h('tr', {}, h('td', {}, t.topic),
          statCell(t.types.mcq_single), statCell(t.types.mcq_multi), statCell(t.types.numerical), statCell(t.types.matrix), statCell(t.types.comprehension))))))
        : h('p', { class: 'muted' }, 'Nothing here yet.'));
  }
  paintStats();

  async function tagAll() {
    const start = tagBtn.textContent;
    tagBtn.disabled = true;
    tagBtn.textContent = 'Tagging with Gemini\u2026';
    let tagged = 0;
    try {
      for (let round = 0; round < 40; round += 1) {
        const res = await api('POST', `/api/ws/${ws.id}/tag-difficulty`, { limit: 20 });
        tagged += res.tagged;
        if (!res.remaining || !res.tagged) break;
      }
      toast(tagged ? `Gemini tagged ${tagged} question${tagged === 1 ? '' : 's'}.` : 'Every question already has a Gemini tag.');
    } catch (e) { toast(e.message, true); }
    tagBtn.disabled = false;
    tagBtn.textContent = start;
    stats = await api('GET', `/api/ws/${ws.id}/stats`);
    paintStats();
    await refreshWorkspaces();
    await load(true);
  }

  const tagBtn = h('button', { class: 'btn small', type: 'button', onclick: tagAll,
    disabled: !(stats.ai && stats.ai.enabled),
    title: stats.ai && stats.ai.enabled ? 'Ask Gemini to tag the questions it has not tagged yet'
      : 'Set GEMINI_API_KEY on the server to turn on Gemini tagging' },
  'Tag difficulties with AI' + (stats.untagged ? ` (${stats.untagged})` : ''));
  const aiNote = stats.ai && stats.ai.enabled ? null
    : h('span', { class: 'small muted' }, 'Gemini tagging is off: set GEMINI_API_KEY.');

  const sel = (key, options) => h('select', { 'aria-label': key, onchange: (e) => { filters[key] = e.target.value; load(true); } },
    options.map(([v, l]) => h('option', { value: v }, l)));
  const topicFilter = h('select', { 'aria-label': 'topic', onchange: (e) => { filters.topic = e.target.value; load(true); } },
    h('option', { value: '' }, 'All topics'), topicOptions(ws, { unsorted: true }));

  // Questions whose topic could not be decided wait in Unsorted; they are never put in a paper.
  const unsorted = ws.topics.find((t) => t.kind === 'unsorted');
  const unsortedBox = h('div');
  function paintUnsorted() {
    const n = unsorted ? unsorted.questions : 0;
    if (!n) { unsortedBox.replaceChildren(); return; }
    const sortBtn = h('button', { class: 'btn small', type: 'button', onclick: async () => {
      sortBtn.disabled = true; sortBtn.textContent = 'Sorting\u2026';
      const res = await attempt(() => api('POST', `/api/ws/${ws.id}/sort`, {}));
      if (res) {
        toast(res.moved ? `${res.moved} question${res.moved === 1 ? '' : 's'} sorted. ${res.left} still need you.` : 'None could be sorted with confidence. Choose their topics below.');
        await refreshWorkspaces(); render();
      } else { sortBtn.disabled = false; sortBtn.textContent = 'Sort automatically'; }
    } }, 'Sort automatically');
    unsortedBox.replaceChildren(h('div', { class: 'banner unsorted-banner' },
      h('span', { class: 'grow' }, h('strong', {}, `${n} question${n === 1 ? '' : 's'} need a topic. `),
        'They stay out of papers until you choose one.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', type: 'button', onclick: () => { topicFilter.value = String(unsorted.id); filters.topic = topicFilter.value; load(true); } }, 'Show them'),
        sortBtn)));
  }
  paintUnsorted();
  const afterSort = async (removeEl, n) => {
    removeEl.remove();
    if (unsorted) { unsorted.questions = Math.max(0, unsorted.questions - n); paintUnsorted(); }
    refreshWorkspaces();
  };
  let timer;
  const search = h('input', { type: 'search', placeholder: 'Search question text', 'aria-label': 'Search',
    oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { filters.q = e.target.value; load(true); }, 250); } });

  body.append(
    unsortedBox,
    h('details', { class: 'card', open: true },
      h('summary', {}, h('strong', {}, 'Bank health by topic')),
      statsBox),
    h('div', { class: 'row spread', style: 'margin:1.2rem 0 0' },
      h('div', { class: 'row' },
        topicFilter,
        sel('qtype', [['', 'All types']].concat(Object.entries(QTYPE), [['comprehension', 'Paragraph questions']])),
        sel('status', [['', 'Any state'], ['fresh', 'Fresh'], ['used', 'Used'], ['set_aside', 'Set aside']]),
        sel('source', [['', 'Any source'], ['new', 'My own questions'], ['pyq', 'Past-year papers']])),
      h('div', { class: 'row', style: 'margin-left:auto' }, aiNote, tagBtn)),
    h('div', { class: 'row', style: 'margin:.8rem 0' }, h('div', { class: 'grow' }, search), count),
    list, h('div', { style: 'margin-top:1rem' }, more));
  await load(true);
}

function questionCard(ws, q, reload) {
  const letters = new Set(q.answer.split(','));
  const choices = q.qtype === 'numerical' ? h('div', { class: 'answer-line' }, 'Answer: ' + q.answer)
    : q.qtype === 'matrix' ? h('div', {}, h('div', { class: 'answer-line' }, 'Answer: ' + q.answer))
      : h('ul', { class: 'opts' }, q.options.map((o, i) => h('li', { class: letters.has('ABCD'[i]) ? 'correct' : '' },
        h('span', { class: 'opt-key' }, 'ABCD'[i] + '.'), mathText(o, 'span'))));
  const detail = h('div', { hidden: true }, choices,
    solutionNode(q, q.solution_figure_id ? '/api/figures/' + q.solution_figure_id : null));
  const toggle = h('button', { class: 'btn small', type: 'button', onclick: () => {
    detail.hidden = !detail.hidden; toggle.textContent = detail.hidden ? 'Show answer' : 'Hide answer';
  } }, 'Show answer');
  return h('article', { class: 'q' + (q.passage_id ? ' sub' : '') },
    h('div', { class: 'q-meta' }, q.passage_id ? chip('Question ' + q.passage_pos) : chip(q.topic), chip(QTYPE[q.qtype]), chip(LEVEL[q.difficulty]), chip(STATUS[q.status], q.status),
      q.difficulty_auto ? chip('Gemini', 'ai') : null,
      q.topic_auto && !q.passage_id ? h('span', { class: 'chip ai', title: `Topic chosen by ${q.topic_auto === 2 ? 'Gemini' : 'keyword matching'} (${Math.round((q.topic_confidence || 0) * 100)}% sure)` }, q.topic_auto === 2 ? 'Topic: Gemini' : 'Topic: matched') : null,
      q.source === 'pyq' ? chip(q.source_ref ? 'PYQ: ' + q.source_ref : 'PYQ') : null,
      q.times_used ? chip('used ' + q.times_used + 'x') : null,
      q.solution_ai ? unverifiedChip() : null),
    mathText(q.text, 'div', 'q-text'),
    q.qtype === 'matrix' ? matrixNode(q.left, q.right) : null,
    q.figure_id ? h('img', { class: 'fig', src: '/api/figures/' + q.figure_id, alt: 'Figure for this question', loading: 'lazy' }) : null,
    detail,
    h('div', { class: 'q-actions' }, toggle,
      h('button', { class: 'btn small', type: 'button', onclick: () => {
        const dlg = openDialog('Edit question', questionForm(ws, q, async () => { dlg.close(); toast('Question saved.'); reload(); }));
      } }, 'Edit'),
      h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
        if (!confirm(q.passage_id ? 'Delete this question from its paragraph?' : 'Delete this question from the bank?')) return;
        if (await attempt(() => api('DELETE', `/api/ws/${ws.id}/questions/${q.id}`))) { toast('Question deleted.'); await refreshWorkspaces(); reload(); }
      } }, 'Delete')));
}

// Under an Unsorted question (or paragraph): the likely topics as one-tap buttons, and the full list.
function sortRow(ws, q, cardEl, afterSort, anchor) {
  const ids = [q.id];
  const n = q.passage_id ? null : 1;
  const sugBox = h('div', { class: 'row sug' }, h('span', { class: 'small muted' }, 'Finding likely topics\u2026'));
  const pickSel = h('select', { 'aria-label': 'Topic for this question' }, h('option', { value: '' }, 'Choose a topic'), topicOptions(ws));
  async function move(topicId) {
    if (!topicId) return;
    const res = await attempt(() => api('POST', `/api/ws/${ws.id}/questions/topic`, { ids, topic_id: Number(topicId) }));
    if (res) { toast(`Moved to ${topicName(ws, Number(topicId))}.`); afterSort(cardEl, n || res.moved); }
  }
  const el = h('div', { class: 'sort-row' }, h('strong', { class: 'small' }, 'Choose its topic:'), sugBox,
    h('div', { class: 'row' }, pickSel, h('button', { class: 'btn small primary', type: 'button', onclick: () => move(pickSel.value) }, 'Move')));
  if (anchor) anchor.after(el); else cardEl.querySelector('.q-actions').before(el);
  return {
    qid: q.id,
    fill: (sugs) => sugBox.replaceChildren(...(sugs.length
      ? sugs.map((tid) => h('button', { class: 'btn small sug-btn', type: 'button', onclick: () => move(tid) }, topicName(ws, tid)))
      : [h('span', { class: 'small muted' }, 'No likely topic found. Pick one from the list.')])),
  };
}

// A paragraph and its questions, shown as one block. The questions are added to it as they load.
function passageCard(ws, q, reload) {
  const subs = h('div', { class: 'subs' });
  const head = h('div', { class: 'q-meta' }, chip(q.topic), chip('Paragraph'), q.source === 'pyq' ? chip(q.source_ref ? 'PYQ: ' + q.source_ref : 'PYQ') : null);
  const el = h('article', { class: 'q pcard' }, head, passageNode(q.passage_text, q.passage_figure_id), subs,
    h('div', { class: 'q-actions' },
      h('button', { class: 'btn small', type: 'button', onclick: () => {
        const dlg = openDialog('Edit paragraph', passageEditForm(ws, q, () => { dlg.close(); toast('Paragraph saved.'); reload(); }));
      } }, 'Edit paragraph'),
      h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
        if (!confirm('Delete this paragraph and all its questions?')) return;
        if (await attempt(() => api('DELETE', `/api/ws/${ws.id}/passages/${q.passage_id}`))) { toast('Paragraph deleted.'); await refreshWorkspaces(); reload(); }
      } }, 'Delete paragraph')));
  return { id: q.passage_id, el, add: (card) => subs.append(card) };
}

function passageEditForm(ws, q, onSaved) {
  const topic = h('select', { required: true, value: q.topic_id }, topicOptions(ws, { keep: q.topic_id }));
  const text = h('textarea', { required: true, value: q.passage_text, style: 'min-height:9rem' });
  const fig = figureControl(ws, q.passage_figure_id);
  const err = h('div', { class: 'error', role: 'alert' });
  return h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault(); err.textContent = '';
    try {
      await api('PUT', `/api/ws/${ws.id}/passages/${q.passage_id}`, { topic_id: Number(topic.value), text: text.value, figure_id: fig.get() });
      await refreshWorkspaces(); onSaved();
    } catch (e) { err.textContent = e.message; }
  } }, field('Topic', topic), field('Paragraph', text), fig.el, err,
  h('p', { class: 'hint' }, 'Edit the questions of this paragraph one by one with their own Edit buttons.'),
  h('button', { class: 'btn primary', type: 'submit' }, 'Save paragraph'));
}

/* ---------- a picture attached to a question ---------- */
// The teacher takes a photo or picks an image. It is shrunk here (1200 px, JPEG on a white background) and
// compressed again on the server. Nothing is read from the picture: it is shown as it is.
function figureControl(ws, initialId, onChange, opts) {
  const o = Object.assign({ label: 'Figure (optional)', noun: 'figure', alt: 'Figure attached to this question',
    hint: 'A diagram, graph or circuit that the question needs. On a phone "Take a photo" opens the camera.' }, opts || {});
  let id = initialId || null;
  const box = h('div', { class: 'fig-box' });
  const status = h('div', { class: 'small muted', 'aria-live': 'polite' });
  async function pick(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    status.textContent = 'Uploading\u2026';
    try {
      const blob = await shrinkPhoto(f, 1200);
      const r = await uploadFile(`/api/ws/${ws.id}/figures`, blob);
      if (onChange) await onChange(r.figure_id);
      id = r.figure_id;
    } catch (err) { toast(err.message, true); }
    status.textContent = '';
    paint();
  }
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: pick });
  const picker = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: pick });
  function paint() {
    put(box, id ? h('img', { class: 'fig', src: '/api/figures/' + id, alt: o.alt }) : null,
      h('div', { class: 'row' },
        h('button', { class: 'btn small', type: 'button', onclick: () => camera.click() }, id ? 'Retake photo' : 'Take a photo'),
        h('button', { class: 'btn small', type: 'button', onclick: () => picker.click() }, id ? 'Choose another image' : 'Choose an image'),
        id ? h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
          try { if (onChange) await onChange(null); id = null; } catch (err) { toast(err.message, true); }
          paint();
        } }, 'Remove ' + o.noun) : null),
      status, camera, picker);
  }
  paint();
  return {
    el: h('div', { class: 'field' }, h('label', {}, o.label), box, h('div', { class: 'hint' }, o.hint)),
    get: () => id,
    reset: () => { id = null; paint(); },
  };
}

/* ---------- a solution: text, an optional picture, and an optional Gemini draft that stays "unverified" ---------- */
// Gemini never fills a solution in by itself. A draft comes only from the button, is labelled "AI draft,
// unverified" in the bank, on papers and on answer keys, until the teacher ticks that they checked it.
let CONFIG = null;
async function appConfig() {
  if (!CONFIG) CONFIG = await api('GET', '/api/config');
  return CONFIG;
}

function unverifiedChip() {
  return h('span', { class: 'chip warn', title: 'Written by Gemini and not yet checked by the teacher' }, 'AI draft, unverified');
}

function solutionField(ws, v, question, opts) {
  const o = Object.assign({ picture: true, minHeight: null, onPicture: null }, opts || {});
  const text = h('textarea', { value: v.solution || '', 'aria-label': 'Solution',
    placeholder: 'Optional: the worked solution, for the answer key and your own view.', style: o.minHeight ? `min-height:${o.minHeight}` : null });
  let ai = !!v.solution_ai;
  const checked = h('input', { type: 'checkbox' });
  const mark = h('div', { class: 'row', style: 'gap:.6rem' }, unverifiedChip(),
    h('label', { class: 'small' }, checked, ' I checked this solution'));
  const status = h('span', { class: 'small muted', 'aria-live': 'polite' });
  const draft = h('button', { class: 'btn small', type: 'button', title: 'Gemini writes a draft from the question text. You check it.', onclick: async () => {
    const q = question();
    if (!String(q.text || '').trim()) return toast('Write the question first.', true);
    if (text.value.trim() && !confirm('Replace the solution you have with a Gemini draft?')) return;
    draft.disabled = true; status.textContent = 'Gemini is drafting\u2026';
    try {
      const r = await api('POST', `/api/ws/${ws.id}/solution-draft`, q);
      text.value = r.solution; ai = true; checked.checked = false; paint();
      toast('AI draft added. It stays marked unverified until you tick that you checked it.');
    } catch (e) { toast(e.message, true); }
    draft.disabled = false; status.textContent = '';
  } }, 'Draft with Gemini');
  function paint() { mark.hidden = !ai || !text.value.trim(); }
  text.addEventListener('input', paint);
  paint();
  draft.hidden = true;
  appConfig().then((c) => { draft.hidden = !(c.ai && c.ai.enabled); }).catch(() => {});
  const pic = o.picture ? figureControl(ws, v.solution_figure_id, o.onPicture, { label: 'Solution picture (optional)', noun: 'picture',
    alt: 'Picture in the solution', hint: 'A diagram that is part of the solution. Shown only on answer keys and to you.' }) : null;
  return {
    el: h('div', { class: 'stack', style: 'gap:.4rem' },
      field('Solution', text), h('div', { class: 'row', style: 'gap:.6rem' }, draft, status), mark, pic ? pic.el : null),
    get: () => ({ solution: text.value, solution_ai: ai && !checked.checked && !!text.value.trim(),
      solution_figure_id: pic ? pic.get() : null }),
    reset: () => { text.value = ''; ai = false; checked.checked = false; if (pic) pic.reset(); paint(); },
  };
}

function solutionNode(q, figureUrl) {
  if (!q.solution && !figureUrl) return null;
  return h('div', { class: 'small muted solution', style: 'margin-top:.5rem' },
    h('span', {}, 'Solution: '), q.solution_ai ? unverifiedChip() : null, q.solution ? mathText(q.solution, 'span') : null,
    figureUrl ? h('img', { class: 'fig', src: figureUrl, alt: 'Picture in the solution', loading: 'lazy' }) : null);
}

function answerHint(t) {
  return t === 'mcq_single' ? 'One letter: A, B, C or D.' : t === 'mcq_multi' ? 'One or more letters, like A,C.'
    : t === 'matrix' ? MATRIX_HINT : 'A number, like 12.5';
}

function questionForm(ws, q, onSaved) {
  const inPassage = !!(q && q.passage_id); // a question of a paragraph: same topic as the paragraph, no matrix
  const v = q || { topic_id: '', qtype: 'mcq_single', difficulty: 'auto', text: '', options: ['', '', '', ''], answer: '', solution: '', left: [], right: [] };
  const topic = h('select', { required: true, value: v.topic_id, disabled: inPassage }, h('option', { value: '' }, 'Choose a topic'),
    topicOptions(ws, { keep: v.topic_id || null }));
  const qtype = h('select', { value: v.qtype }, Object.entries(QTYPE).filter(([k]) => !inPassage || PASSAGE_TYPES.includes(k))
    .map(([k, l]) => h('option', { value: k }, l)));
  const diff = h('select', { value: v.difficulty }, (inPassage ? [] : [['auto', 'Auto (Gemini)']])
    .concat(Object.entries(LEVEL)).map(([k, l]) => h('option', { value: k }, l)));
  const text = h('textarea', { required: true, value: v.text, placeholder: 'Write the question. Put formulas between dollar signs, like $v = u + at$.' });
  const opts = [0, 1, 2, 3].map((i) => h('input', { type: 'text', value: v.options[i], 'aria-label': 'Option ' + 'ABCD'[i] }));
  const optBox = h('div', { class: 'grid2' }, opts.map((o, i) => field('Option ' + 'ABCD'[i], o)));
  let timer;
  const later = () => { clearTimeout(timer); timer = setTimeout(sync, 200); };
  const mx = matrixEditor(v, later);
  const answer = h('input', { type: 'text', value: v.answer, required: true });
  const answerField = field('Correct answer', answer);
  const hintEl = answerField.querySelector('.hint') || answerField.appendChild(h('div', { class: 'hint' }));
  const preview = h('div', { class: 'preview', 'aria-live': 'polite' });
  const err = h('div', { class: 'error', role: 'alert' });

  function sync() {
    const t = qtype.value;
    optBox.hidden = t === 'numerical' || t === 'matrix';
    mx.el.hidden = t !== 'matrix';
    hintEl.textContent = answerHint(t);
    put(preview, mathText(text.value || 'Preview appears here.'),
      t === 'matrix' ? matrixNode(mx.left(), mx.right()) : null,
      t === 'numerical' || t === 'matrix' ? null : h('ul', { class: 'opts' }, opts.map((o, i) => h('li', {}, h('span', { class: 'opt-key' }, 'ABCD'[i] + '.'), mathText(o.value, 'span')))));
  }
  [qtype, text, ...opts].forEach((el) => el.addEventListener('input', later));
  qtype.addEventListener('change', sync);
  sync();

  const fig = figureControl(ws, v.figure_id);
  const sol = solutionField(ws, v, () => ({ qtype: qtype.value, text: text.value, options: opts.map((o) => o.value),
    left: mx.left(), right: mx.right(), answer: answer.value }));
  const form = h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    const payload = { topic_id: Number(topic.value), qtype: qtype.value, difficulty: diff.value, text: text.value,
      opt_a: opts[0].value, opt_b: opts[1].value, opt_c: opts[2].value, opt_d: opts[3].value, answer: answer.value, figure_id: fig.get(), ...sol.get() };
    if (qtype.value === 'matrix') { payload.left = mx.left(); payload.right = mx.right(); }
    try {
      if (q) await api('PUT', `/api/ws/${ws.id}/questions/${q.id}`, payload);
      else await api('POST', `/api/ws/${ws.id}/questions`, payload);
      if (!q) { text.value = ''; opts.forEach((o) => { o.value = ''; }); mx.set([], []); answer.value = ''; sol.reset(); fig.reset(); sync(); text.focus(); }
      await refreshWorkspaces();
      onSaved();
    } catch (e) { err.textContent = e.message; }
  } },
  field('Topic', topic),
  h('div', { class: 'grid2' }, field('Type', qtype), field('Difficulty', diff)),
  inPassage ? null : h('p', { class: 'hint', style: 'margin:-.3rem 0 .9rem' },
    'Auto asks Gemini to read the question and tag it easy, medium or hard. Pick a level to set it yourself.'),
  field('Question', text), mx.el, optBox, answerField, fig.el, sol.el, preview, err,
  h('button', { class: 'btn primary', type: 'submit' }, q ? 'Save question' : 'Add question'));
  return form;
}

/* ---------- a paragraph with its questions ---------- */
// One question inside a paragraph: a type (never matrix), a level, the text, options and the answer.
function subQuestionEditor(ws, no, onRemove) {
  const qtype = h('select', { 'aria-label': 'Type' }, PASSAGE_TYPES.map((k) => h('option', { value: k }, QTYPE[k])));
  const diff = h('select', { 'aria-label': 'Difficulty', value: '2' }, Object.entries(LEVEL).map(([k, l]) => h('option', { value: k }, l)));
  const text = h('textarea', { 'aria-label': 'Question', required: true, style: 'min-height:4rem' });
  const opts = [0, 1, 2, 3].map((i) => h('input', { type: 'text', 'aria-label': 'Option ' + 'ABCD'[i] }));
  const optBox = h('div', { class: 'grid2' }, opts.map((o, i) => field('Option ' + 'ABCD'[i], o)));
  const answer = h('input', { type: 'text', required: true, 'aria-label': 'Correct answer' });
  const hint = h('div', { class: 'hint' });
  const sol = solutionField(ws, {}, () => ({ qtype: qtype.value, text: text.value, options: opts.map((o) => o.value), answer: answer.value }),
    { minHeight: '3rem' });
  const sync = () => { optBox.hidden = qtype.value === 'numerical'; hint.textContent = answerHint(qtype.value); };
  qtype.addEventListener('change', sync);
  sync();
  const el = h('div', { class: 'card stack sub-editor' },
    h('div', { class: 'row spread' }, h('strong', { class: 'sub-no' }, 'Question ' + no), onRemove ? h('button', { class: 'btn small danger', type: 'button', onclick: onRemove }, 'Remove') : null),
    h('div', { class: 'grid2' }, field('Type', qtype), field('Difficulty', diff)),
    field('Question', text), optBox, h('div', {}, field('Correct answer', answer), hint), sol.el);
  return {
    el,
    setNo: (n) => { el.querySelector('.sub-no').textContent = 'Question ' + n; },
    get: () => ({ qtype: qtype.value, difficulty: Number(diff.value), text: text.value, opt_a: opts[0].value, opt_b: opts[1].value,
      opt_c: opts[2].value, opt_d: opts[3].value, answer: answer.value, ...sol.get() }),
    clear: () => { [text, answer, ...opts].forEach((i) => { i.value = ''; }); sol.reset(); },
  };
}

function passageForm(ws, onSaved) {
  const topic = h('select', { required: true }, h('option', { value: '' }, 'Choose a topic'), topicOptions(ws));
  const text = h('textarea', { required: true, style: 'min-height:9rem', placeholder: 'Paste or type the paragraph. Put formulas between dollar signs.' });
  const fig = figureControl(ws, null);
  const err = h('div', { class: 'error', role: 'alert' });
  const preview = h('div', { class: 'preview', 'aria-live': 'polite' });
  const list = h('div', { class: 'stack' });
  const subs = [];
  let timer;
  text.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => put(preview, text.value ? passageNode(text.value, null) : null), 250); });
  const addBtn = h('button', { class: 'btn small', type: 'button', onclick: () => addSub() }, 'Add another question');
  function renumber() { subs.forEach((s, i) => s.setNo(i + 1)); addBtn.hidden = subs.length >= 6; }
  function addSub() {
    const sub = subQuestionEditor(ws, subs.length + 1, () => {
      if (subs.length <= 1) return;
      subs.splice(subs.indexOf(sub), 1); sub.el.remove(); renumber();
    });
    subs.push(sub); list.append(sub.el); renumber();
  }
  addSub();
  return h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault(); err.textContent = '';
    try {
      await api('POST', `/api/ws/${ws.id}/passages`, { topic_id: Number(topic.value), text: text.value, figure_id: fig.get(), questions: subs.map((s) => s.get()) });
      await refreshWorkspaces();
      text.value = ''; put(preview); fig.reset(); subs.splice(1).forEach((s) => s.el.remove()); subs[0].clear(); renumber();
      onSaved();
    } catch (e) { err.textContent = e.message; }
  } },
  field('Topic', topic), field('Paragraph', text), fig.el, preview,
  h('h3', {}, 'Questions on this paragraph'),
  h('p', { class: 'hint', style: 'margin-top:.2rem' }, 'Between 1 and 6. The paragraph and its questions always go into a paper together, and are used up and replaced together.'),
  list, addBtn, err, h('button', { class: 'btn primary', type: 'submit' }, 'Save paragraph'));
}

/* ---------- add questions: choose how, then read, review and save ---------- */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sourceFields() {
  const kind = h('select', {}, h('option', { value: 'new' }, 'My own questions'), h('option', { value: 'pyq' }, 'A past-year paper (PYQ)'));
  const ref = h('input', { type: 'text', maxlength: 200, placeholder: 'Optional, for example JEE Main 2023, 25 Jan, shift 1' });
  return {
    el: h('div', { class: 'grid2' }, field('This material is', kind), field('Source note', ref)),
    values: () => ({ source: kind.value, source_ref: ref.value.trim() }),
  };
}

function readProgress() {
  const bar = h('progress', { class: 'read', max: 1, value: 0, hidden: true, 'aria-label': 'Reading progress' });
  const text = h('div', { class: 'small', 'aria-live': 'polite' });
  return {
    el: h('div', { class: 'stack' }, bar, text),
    set: (done, total, message) => { bar.hidden = false; bar.max = total || 1; bar.value = done; text.textContent = message; },
    say: (message) => { text.textContent = message; },
  };
}

// Ask Gemini to read each unread page group in turn. The free tier has per-minute limits, so a
// "rate limit" answer is waited out and retried instead of failing the whole upload.
async function readChunks(batchId, total, done, ui) {
  let found = 0;
  for (let i = 0; i < total; i += 1) {
    if (done.includes(i)) continue;
    ui.set(i, total, `Gemini is reading part ${i + 1} of ${total}\u2026`);
    for (let attempt = 1; ; attempt += 1) {
      try {
        found += (await api('POST', `/api/imports/${batchId}/extract`, { chunk: i })).found;
        break;
      } catch (e) {
        if (/rate limit/i.test(e.message) && attempt <= 4) {
          ui.say(`Gemini's free limit was reached. Waiting 30 seconds, then trying part ${i + 1} again (try ${attempt} of 4).`);
          await sleep(30000);
          continue;
        }
        throw e;
      }
    }
  }
  ui.set(total, total, 'Finished reading.');
  return found;
}

async function tabAdd(ws, body) {
  const [cfg, open] = await Promise.all([api('GET', '/api/config'), api('GET', `/api/ws/${ws.id}/imports`)]);
  const aiOn = cfg.ai && cfg.ai.enabled;
  const panel = h('div', { style: 'margin-top:1.2rem' });
  const aiNote = aiOn ? null : h('div', { class: 'banner', style: 'margin-bottom:1rem' },
    'Reading pages needs a Gemini key. Set GEMINI_API_KEY on the server and restart it. Typing a question and CSV import work without it.');

  function paintPdf(box) {
    const src = sourceFields();
    const file = h('input', { type: 'file', accept: 'application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const forceAi = h('input', { type: 'checkbox' });
    const forceRow = h('label', { class: 'small', hidden: !aiOn }, forceAi, ' Read this PDF with Gemini even if it has typed text (for layouts the code cannot follow)');
    const ui = readProgress();
    const go = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      const f = file.files[0];
      if (!f) return toast('Choose a PDF or Word file first.', true);
      const name = f.name.toLowerCase();
      if (name.endsWith('.doc')) return toast('Old .doc files cannot be read. Open it in Word and save it as .docx.', true);
      const kind = name.endsWith('.docx') ? 'docx' : 'pdf';
      go.disabled = true;
      try {
        const { batch_id } = await api('POST', `/api/ws/${ws.id}/imports`, Object.assign({ kind, name: f.name, use_ai: kind === 'pdf' && forceAi.checked }, src.values()));
        ui.say(kind === 'docx' ? 'Uploading and reading the Word file\u2026' : 'Uploading the PDF and looking for typed text\u2026');
        const info = await uploadFile(`/api/imports/${batch_id}/file`, f);
        if (info.reader === 'ai') {
          if (!aiOn) {
            toast((info.note || 'This PDF needs Gemini to read it.') + ' Reading pages needs a Gemini key; the upload is kept under Unfinished uploads.', true);
            go.disabled = false;
            return render();
          }
          if (info.note) ui.say(info.note);
          await readChunks(batch_id, info.chunks, [], ui);
        }
        location.hash = `#/ws/${ws.id}/review/${batch_id}`;
      } catch (e) { toast(e.message, true); }
      go.disabled = false;
    } }, 'Read this file');
    box.append(h('div', { class: 'card stack' }, h('h2', {}, 'Upload a PDF or Word file'),
      h('p', { class: 'muted' }, 'Up to 40 MB. A typed PDF or a Word (.docx) file is read with code, without AI: numbered questions, options (A) to (D), printed answers and solutions, and an answer key or solutions section at the back matched by question number. Gemini only suggests topics the keywords cannot settle. A scanned PDF is read once by Gemini, which copies the questions and any printed answers and solutions. You check everything before it enters the bank.'),
      aiOn ? null : h('div', { class: 'banner' }, 'Typed PDFs and Word files work without Gemini. Scanned PDFs and photos need a Gemini key (GEMINI_API_KEY on the server).'),
      src.el, field('PDF or Word file', file), forceRow, h('div', {}, go), ui.el));
  }

  function paintPhoto(box) {
    const src = sourceFields();
    const shots = [];
    const thumbs = h('div', { class: 'thumbs' });
    const ui = readProgress();
    function paintThumbs() {
      thumbs.replaceChildren(...shots.map((s, i) => h('div', { class: 'thumb' }, h('img', { src: s.url, alt: 'Photo ' + (i + 1) }),
        h('button', { type: 'button', class: 'btn small', 'aria-label': 'Remove photo ' + (i + 1), onclick: () => { URL.revokeObjectURL(s.url); shots.splice(i, 1); paintThumbs(); } }, '\u00d7'))));
    }
    async function take(files) {
      for (const f of files) {
        try {
          const blob = await shrinkPhoto(f);
          shots.push({ blob, url: URL.createObjectURL(blob) });
        } catch (e) { toast(e.message, true); }
      }
      paintThumbs();
    }
    const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: (e) => { take([...e.target.files]); e.target.value = ''; } });
    const picker = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: (e) => { take([...e.target.files]); e.target.value = ''; } });
    const go = h('button', { class: 'btn primary', type: 'button', disabled: !aiOn, onclick: async () => {
      if (!shots.length) return toast('Add at least one photo first.', true);
      go.disabled = true;
      try {
        const { batch_id } = await api('POST', `/api/ws/${ws.id}/imports`, Object.assign({ kind: 'photos', name: shots.length + ' photo' + (shots.length === 1 ? '' : 's') }, src.values()));
        for (let i = 0; i < shots.length; i += 1) {
          ui.set(i, shots.length, `Uploading photo ${i + 1} of ${shots.length}\u2026`);
          await uploadFile(`/api/imports/${batch_id}/file`, shots[i].blob);
        }
        await readChunks(batch_id, shots.length, [], ui);
        location.hash = `#/ws/${ws.id}/review/${batch_id}`;
      } catch (e) { toast(e.message, true); }
      go.disabled = !aiOn;
    } }, 'Read these photos');
    box.append(h('div', { class: 'card stack' }, h('h2', {}, 'Capture a photo'),
      h('p', { class: 'muted' }, 'On a phone the first button opens the camera; on a computer it opens a file picker. Take one clear photo per page, flat and well lit, then add more. Photos are shrunk before upload.'),
      aiNote, src.el,
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: () => camera.click() }, 'Take a photo'),
        h('button', { class: 'btn', type: 'button', onclick: () => picker.click() }, 'Choose pictures'), camera, picker),
      thumbs, h('div', {}, go), ui.el));
  }

  function paintCsv(box) {
    const src = sourceFields();
    const result = h('div', { class: 'stack', 'aria-live': 'polite' });
    const paste = h('textarea', { style: 'font-family:monospace;min-height:7rem', placeholder: 'Or paste CSV rows here' });
    const file = h('input', { type: 'file', accept: '.csv,text/csv', onchange: async (e) => { const f = e.target.files[0]; if (f) paste.value = await f.text(); } });
    box.append(h('div', { class: 'card stack' }, h('h2', {}, 'Import a CSV file'),
      h('p', { class: 'muted' }, 'Export your sheet from Excel as CSV. Columns: topic, type, question, option_a to option_d, answer, solution, and difficulty (easy, medium or hard; empty means medium, and auto asks Gemini). The file is read with code; Gemini is only asked for topics the keywords cannot settle. For matrix match questions use type matrix and fill the columns left and right, with the items separated by | and the answer like A-P,Q;B-R. Optional columns source (new or pyq) and source_ref override the choices below. Topic names should match the ones in this subject; when the topic is empty or unknown, a topic is picked from the syllabus, and questions it is not sure about wait in Unsorted on the Questions tab.'),
      h('a', { href: '/sample_questions.csv', download: 'sample_questions.csv' }, 'Download a sample file'),
      src.el, field('CSV file', file), paste,
      h('div', {}, h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        const res = await attempt(() => api('POST', `/api/ws/${ws.id}/import`, Object.assign({ csv: paste.value }, src.values())));
        if (!res) return;
        await refreshWorkspaces();
        put(result, h('div', { class: 'banner' }, `Added ${res.added} question${res.added === 1 ? '' : 's'}.` +
          (res.unsorted ? ` ${res.unsorted} had no clear topic and wait in Unsorted on the Question bank tab.` : '') +
          (res.errors.length ? ` ${res.errors.length} row${res.errors.length === 1 ? '' : 's'} need attention:` : '')),
        res.errors.length ? h('ul', {}, res.errors.slice(0, 40).map((e) => h('li', {}, `Row ${e.row}: ${e.error}`))) : null);
      } }, 'Import questions')), result));
  }

  function paintOne(box) {
    box.append(h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:1rem' }, 'Type one question'),
      questionForm(ws, null, () => toast('Question added.'))));
  }

  function paintPara(box) {
    box.append(h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:1rem' }, 'Type a paragraph with its questions'),
      passageForm(ws, () => toast('Paragraph added.'))));
  }

  const choices = [
    ['pdf', 'Upload a PDF or Word file', 'Papers, chapters, a book, typed or scanned', paintPdf],
    ['photo', 'Capture a photo', 'Camera or pictures of pages', paintPhoto],
    ['csv', 'Import a CSV', 'A sheet you already have', paintCsv],
    ['one', 'Type one question', 'Single, multiple, numerical or matrix match', paintOne],
    ['para', 'Type a paragraph', 'A comprehension passage with its questions', paintPara],
  ];
  const grid = h('div', { class: 'choice-grid', role: 'group', 'aria-label': 'How do you want to add questions?' }, choices.map(([key, title, hint]) =>
    h('button', { type: 'button', class: 'choice', 'data-key': key, 'aria-pressed': 'false', onclick: () => choose(key) }, h('strong', {}, title), h('span', { class: 'small muted' }, hint))));
  function choose(key) {
    grid.querySelectorAll('.choice').forEach((c) => c.setAttribute('aria-pressed', c.dataset.key === key ? 'true' : 'false'));
    panel.replaceChildren();
    choices.find((c) => c[0] === key)[3](panel);
  }

  body.append(h('h2', { style: 'margin-bottom:.8rem' }, 'How do you want to add questions?'), grid);
  if (open.imports.length) {
    body.append(h('div', { class: 'card stack', style: 'margin-top:1.2rem' }, h('h3', {}, 'Unfinished uploads'),
      ...open.imports.map((b) => h('div', { class: 'row spread' },
        h('span', {}, h('strong', {}, b.name), ' ', h('span', { class: 'muted small' },
          `${b.pending} to review` + (b.unread ? `, ${b.unread} part${b.unread === 1 ? '' : 's'} not read yet` : ''))),
        h('span', { class: 'row' },
          h('a', { class: 'btn small', href: `#/ws/${ws.id}/review/${b.id}` }, 'Continue'),
          h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
            if (!confirm('Throw away this upload and its unreviewed questions?')) return;
            if (await attempt(() => api('DELETE', '/api/imports/' + b.id))) render();
          } }, 'Discard'))))));
  }
  body.append(panel);
}

// What reading found: read with code (no AI) or by Gemini, and how many answers came from an answer key.
function readReport(d) {
  const r = d.report || {};
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const lines = [];
  if (d.reader === 'text') {
    lines.push(`Read with code, without AI: ${plural(r.questions || 0, 'question')} found` +
      (r.with_answer != null ? `, ${r.with_answer} with an answer, ${r.with_solution} with a solution.` : '.'));
    if (r.answers_from_key || r.solutions_from_key) {
      lines.push(`${plural(r.answers_from_key || 0, 'answer')} and ${plural(r.solutions_from_key || 0, 'solution')} were matched from the answer key or solutions section by question number.`);
    }
    if (r.answers_unmatched || r.solutions_unmatched) {
      lines.push(`${(r.answers_unmatched || 0) + (r.solutions_unmatched || 0)} key entries had no question with that number (or the number was repeated), so they were not used.`);
    }
    if (r.skipped_images) lines.push(`${plural(r.skipped_images, 'picture')} could not be used (Word drawings or unsupported formats). Attach them by hand where needed.`);
    lines.push('Gemini was asked only for topics the keywords could not settle.');
  } else if (d.reader === 'ai') {
    if (r.note) lines.push(r.note);
    lines.push('Gemini reads each page once and copies printed answers and solutions; it never writes them itself. Answer-key entries are matched to questions by number.');
  }
  if (!lines.length) return null;
  return h('div', { class: 'banner', style: 'margin:1rem 0' }, lines.map((l) => h('div', {}, l)));
}

async function tabReview(ws, body, batchId) {
  let d;
  try { d = await api('GET', `/api/imports/${Number(batchId)}`); } catch (e) {
    return body.append(h('div', { class: 'card' }, h('p', {}, e.message), h('a', { class: 'btn', href: `#/ws/${ws.id}/add` }, 'Back')));
  }
  if (d.workspace_id !== ws.id) {
    return body.append(h('div', { class: 'card' }, h('p', {}, 'That upload belongs to another workspace.'), h('a', { class: 'btn', href: `#/ws/${ws.id}/add` }, 'Back')));
  }
  const cards = [];
  const list = h('div', { class: 'stack' });
  const summary = h('div', { class: 'small muted', 'aria-live': 'polite' });
  const ui = readProgress();
  const unread = d.chunks - d.done.length;

  // How the topic of a waiting question was chosen.
  function topicChip(item) {
    if (item.topic_unsorted) return chip('Topic not sure: check it', 'warn');
    if (item.topic_how === 'keywords' || item.topic_how === 'ai') {
      return h('span', { class: 'chip ai', title: `${Math.round((item.topic_confidence || 0) * 100)}% sure` }, item.topic_how === 'ai' ? 'Topic: Gemini' : 'Topic: matched');
    }
    return null;
  }

  function reviewCard(item, inGroup) {
    const topic = h('select', { 'aria-label': 'Topic', value: item.topic_id || '' }, h('option', { value: '' }, 'Choose a topic'),
      topicOptions(ws, { keep: item.topic_id || null }));
    const qtype = h('select', { 'aria-label': 'Type', value: item.qtype }, Object.entries(QTYPE).filter(([k]) => !inGroup || PASSAGE_TYPES.includes(k)).map(([k, l]) => h('option', { value: k }, l)));
    const diff = h('select', { 'aria-label': 'Difficulty', value: item.difficulty }, Object.entries(LEVEL).map(([k, l]) => h('option', { value: k }, l)));
    const text = h('textarea', { 'aria-label': 'Question', value: item.text });
    const opts = [0, 1, 2, 3].map((i) => h('input', { type: 'text', value: item.options[i] || '', 'aria-label': 'Option ' + 'ABCD'[i] }));
    const optBox = h('div', { class: 'grid2' }, opts.map((o, i) => field('Option ' + 'ABCD'[i], o)));
    let timer;
    const later = () => { clearTimeout(timer); timer = setTimeout(sync, 200); };
    const mx = matrixEditor(item, later);
    const answer = h('input', { type: 'text', value: item.answer, 'aria-label': 'Correct answer' });
    const answerNote = h('div', { class: 'hint' });
    const preview = h('div', { class: 'preview', 'aria-live': 'polite' });
    const pick = inGroup ? null : h('input', { type: 'checkbox', 'aria-label': 'Save this question', checked: !item.duplicate && !!item.answer && !!item.topic_id && !(item.has_figure && !item.figure_id) });
    const err = h('div', { class: 'error', role: 'alert' });
    const fig = inGroup ? null : figureControl(ws, item.figure_id, (figureId) => api('POST', `/api/imports/${d.id}/figure`, { id: item.id, figure_id: figureId }));
    const card = h('article', { class: inGroup ? 'rv sub' : 'rv' });
    const sol = solutionField(ws, item, () => ({ qtype: qtype.value, text: text.value, options: opts.map((o) => o.value),
      left: mx.left(), right: mx.right(), answer: answer.value }), { minHeight: '3.5rem',
      onPicture: (figureId) => api('POST', `/api/imports/${d.id}/figure`, { id: item.id, figure_id: figureId, which: 'solution' }) });

    function sync() {
      optBox.hidden = qtype.value === 'numerical' || qtype.value === 'matrix';
      mx.el.hidden = qtype.value !== 'matrix';
      answerNote.textContent = answer.value.trim() ? answerHint(qtype.value) : 'The source did not show an answer. Enter it before saving.';
      answerNote.className = answer.value.trim() ? 'hint' : 'hint error';
      put(preview, mathText(text.value || ' '),
        qtype.value === 'matrix' ? matrixNode(mx.left(), mx.right()) : null,
        qtype.value === 'numerical' || qtype.value === 'matrix' ? null : h('ul', { class: 'opts' }, opts.map((o, i) => h('li', {}, h('span', { class: 'opt-key' }, 'ABCD'[i] + '.'), mathText(o.value, 'span')))));
    }
    [qtype, text, answer, ...opts].forEach((el) => el.addEventListener('input', later));
    qtype.addEventListener('change', sync);
    sync();

    const source = d.kind === 'docx'
      ? h('a', { href: `/api/imports/${d.id}/source/0`, download: d.name }, 'Download the Word file')
      : d.kind === 'photos'
      ? h('a', { href: `/api/imports/${d.id}/source/${item.chunk}`, target: '_blank', rel: 'noopener', class: 'rv-source' },
        h('img', { src: `/api/imports/${d.id}/source/${item.chunk}`, alt: 'Source photo for this question' }))
      : h('a', { href: `/api/imports/${d.id}/source/${item.chunk}`, target: '_blank', rel: 'noopener' }, 'Open the source pages');
    card.append(
      h('div', { class: 'rv-head' }, inGroup ? h('strong', {}, 'Question ' + inGroup) : h('label', { class: 'row', style: 'margin:0;font-weight:600' }, pick, 'Save'),
        inGroup ? null : chip(item.label), item.number ? chip('Q. ' + item.number) : null,
        item.duplicate ? chip('Already in the bank', 'warn') : null,
        item.answer && item.answer_from === 'key' ? chip('Answer from the answer key') : null,
        item.solution && item.solution_from === 'key' ? chip('Solution from the solutions section') : null,
        item.has_figure ? chip('Needs a figure' + (item.figure_note ? ': ' + item.figure_note : ''), 'warn') : null,
        item.difficulty_ai ? chip('Gemini level', 'ai') : null, inGroup ? null : topicChip(item),
        inGroup ? null : h('span', { class: 'small' }, source)),
      h('div', { class: 'rv-grid' }, inGroup ? null : field('Topic', topic), field('Type', qtype), field('Difficulty', diff)),
      field('Question', text), mx.el, optBox,
      h('div', {}, field('Correct answer', answer), answerNote),
      fig ? fig.el : null, sol.el, preview, err);
    if (item.has_figure && !inGroup) card.append(h('p', { class: 'hint' }, 'This question seems to need a figure. Attach a picture of it above, or skip the question.'));
    return {
      id: item.id, el: card, selected: () => (pick ? pick.checked : true), setError: (m) => { err.textContent = m; card.classList.toggle('bad', !!m); },
      get: () => ({ id: item.id, topic_id: Number(topic.value) || null, qtype: qtype.value, difficulty: Number(diff.value),
        difficulty_ai: item.difficulty_ai && Number(diff.value) === item.difficulty, text: text.value,
        options: opts.map((o) => o.value), left: qtype.value === 'matrix' ? mx.left() : [], right: qtype.value === 'matrix' ? mx.right() : [],
        answer: answer.value, figure_id: fig ? fig.get() : null, ...sol.get() }),
      remove: () => { card.remove(); const i = cards.findIndex((c) => c.id === item.id); if (i >= 0) cards.splice(i, 1); },
    };
  }

  // Questions that share a paragraph are reviewed as one block and saved all together or not at all.
  function groupCard(items) {
    const first = items[0];
    const current = (items.find((i) => i.topic_id) || {}).topic_id || '';
    const topic = h('select', { 'aria-label': 'Topic', value: current }, h('option', { value: '' }, 'Choose a topic'),
      topicOptions(ws, { keep: current || null }));
    const text = h('textarea', { 'aria-label': 'Paragraph', value: first.passage, style: 'min-height:8rem' });
    const preview = h('div', { class: 'preview' });
    let timer;
    const paint = () => put(preview, text.value ? passageNode(text.value, null) : null);
    text.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(paint, 250); });
    paint();
    const fig = figureControl(ws, first.figure_id, (figureId) => api('POST', `/api/imports/${d.id}/figure`, { id: first.id, figure_id: figureId }));
    const members = items.map((it, i) => reviewCard(it, i + 1));
    const pick = h('input', { type: 'checkbox', 'aria-label': 'Save this paragraph', checked: !!topic.value && items.length <= 6 && items.every((i) => !!i.answer) });
    const err = h('div', { class: 'error', role: 'alert' });
    const card = h('article', { class: 'rv group' },
      h('div', { class: 'rv-head' }, h('label', { class: 'row', style: 'margin:0;font-weight:600' }, pick, 'Save paragraph'),
        chip(first.label), chip('Paragraph with ' + items.length + ' question' + (items.length === 1 ? '' : 's')),
        first.has_figure ? chip('Needs a figure' + (first.figure_note ? ': ' + first.figure_note : ''), 'warn') : null),
      field('Topic', topic), field('Paragraph', text), fig.el, preview, err,
      h('div', { class: 'subs' }, members.map((m) => m.el)));
    return {
      id: first.id, ids: items.map((i) => i.id), isGroup: true, el: card, selected: () => pick.checked,
      setError: (m) => { err.textContent = m; card.classList.toggle('bad', !!m); },
      get: () => ({ topic_id: Number(topic.value) || null, text: text.value, figure_id: fig.get(),
        items: members.map((m) => Object.assign(m.get(), { topic_id: Number(topic.value) || null })) }),
      remove: () => { card.remove(); const i = cards.findIndex((c) => c.id === first.id); if (i >= 0) cards.splice(i, 1); },
    };
  }

  function count() {
    const n = cards.filter((c) => c.selected()).length;
    summary.textContent = `${cards.length} waiting for review, ${n} selected.` + (d.saved ? ` ${d.saved} saved from this upload so far.` : '');
    saveBtn.textContent = `Save ${n} selected`;
    saveBtn.disabled = !n;
    skipBtn.disabled = !n;
    if (!cards.length) {
      list.replaceChildren(h('div', { class: 'card empty' }, d.saved ? `Done. ${d.saved} question${d.saved === 1 ? '' : 's'} saved.` : 'Nothing to review.',
        h('div', { style: 'margin-top:1rem' }, h('a', { class: 'btn primary', href: `#/ws/${ws.id}/bank` }, 'See the question bank'))));
    }
  }

  const saveBtn = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    const chosen = cards.filter((c) => c.selected());
    saveBtn.disabled = true;
    const res = await attempt(() => api('POST', `/api/imports/${d.id}/save`, {
      items: chosen.filter((c) => !c.isGroup).map((c) => c.get()), groups: chosen.filter((c) => c.isGroup).map((c) => c.get()) }));
    if (!res) return count();
    let ok = 0, bad = 0;
    const byId = new Map(res.results.map((r) => [r.id, r]));
    chosen.forEach((c) => {
      const ids = c.isGroup ? c.ids : [c.id];
      const rs = ids.map((i) => byId.get(i)).filter(Boolean);
      if (!rs.length) return;
      const failed = rs.find((r) => !r.ok);
      if (!failed) { ok += ids.length; d.saved += ids.length; c.remove(); } else { bad += 1; c.setError(failed.error); }
    });
    await refreshWorkspaces();
    toast(`Saved ${ok} question${ok === 1 ? '' : 's'}.` + (bad ? ` ${bad} need attention, see the red notes.` : ''), bad > 0 && !ok);
    count();
  } }, 'Save selected');
  const skipBtn = h('button', { class: 'btn', type: 'button', onclick: async () => {
    const chosen = cards.filter((c) => c.selected());
    if (!chosen.length || !confirm(`Skip ${chosen.length} question${chosen.length === 1 ? '' : 's'}? They will not be saved.`)) return;
    if (await attempt(() => api('POST', `/api/imports/${d.id}/skip`, { ids: chosen.flatMap((c) => (c.isGroup ? c.ids : [c.id])) }))) { chosen.forEach((c) => c.remove()); count(); }
  } }, 'Skip selected');
  const setAll = (on) => { cards.forEach((c) => { c.el.querySelector('input[type=checkbox]').checked = on; }); count(); };

  const seenGroups = new Set();
  d.items.forEach((item) => {
    let c;
    if (item.passage_key) {
      if (seenGroups.has(item.passage_key)) return;
      seenGroups.add(item.passage_key);
      c = groupCard(d.items.filter((i) => i.passage_key === item.passage_key));
    } else c = reviewCard(item);
    cards.push(c); list.append(c.el);
  });
  list.addEventListener('change', count);

  body.append(
    h('div', { class: 'row spread' }, h('div', {}, h('h2', {}, 'Review: ' + d.name),
      h('p', { class: 'muted', style: 'margin:.2rem 0 0' }, (d.source === 'pyq' ? 'Past-year paper' : 'Your own questions') + (d.source_ref ? ', ' + d.source_ref : '') + '. Nothing is saved until you press Save.')),
    h('a', { class: 'btn small', href: `#/ws/${ws.id}/add` }, 'Back')),
    readReport(d),
    ...(unread > 0 ? [h('div', { class: 'banner', style: 'margin:1rem 0' }, h('div', { class: 'row spread' },
      h('span', {}, `${unread} part${unread === 1 ? '' : 's'} of this upload ${unread === 1 ? 'has' : 'have'} not been read yet.`),
      h('button', { class: 'btn small', type: 'button', onclick: async (e) => {
        e.target.disabled = true;
        try { await readChunks(d.id, d.chunks, d.done, ui); render(); } catch (err) { toast(err.message, true); e.target.disabled = false; }
      } }, 'Read the rest')), ui.el)] : []),
    h('div', { class: 'row', style: 'margin:1rem 0' }, saveBtn, skipBtn,
      h('button', { class: 'btn small', type: 'button', onclick: () => setAll(true) }, 'Select all'),
      h('button', { class: 'btn small', type: 'button', onclick: () => setAll(false) }, 'Select none'),
      h('span', { style: 'margin-left:auto' }, summary)),
    list);
  count();
}

async function tabGenerate(ws, body, sectionParam) {
  const [stats, mine] = await Promise.all([api('GET', `/api/ws/${ws.id}/paper-counts`), api('GET', '/api/my/exams').catch(() => ({ sections: [] }))]);
  const open = mine.sections.filter((s) => s.workspace_id === ws.id && !s.submitted && s.days_left >= 0);
  const lib = stats.library || { available: false, total: 0, topics: {} };
  const useLib = lib.available && lib.total > 0 && state.useLibrary !== false;
  // Counts per topic and type: the bank, plus the PYQ library when it is switched on.
  const byTopic = Object.fromEntries(stats.topics.map((t) => [t.topic_id, JSON.parse(JSON.stringify(t.types))]));
  if (useLib) {
    Object.entries(lib.topics).forEach(([tid, types]) => {
      const mine = byTopic[tid] || (byTopic[tid] = {});
      Object.entries(types).forEach(([qt, x]) => {
        const m = mine[qt] || (mine[qt] = { fresh: 0, used: 0, set_aside: 0, levels: { 1: 0, 2: 0, 3: 0 } });
        ['fresh', 'used', 'set_aside'].forEach((k) => { m[k] += x[k]; });
        [1, 2, 3].forEach((l) => { m.levels[l] = (m.levels[l] || 0) + (x.levels[l] || 0); });
      });
    });
  }
  const libToggle = lib.available && lib.total > 0 ? h('label', { class: 'lib-toggle' },
    h('input', { type: 'checkbox', checked: useLib, onchange: (e) => { state.useLibrary = e.target.checked; body.replaceChildren(); tabGenerate(ws, body, examSelect.value); } }),
    h('span', {}, h('strong', {}, 'Also use the PYQ library'), h('span', { class: 'small muted' },
      ` ${lib.total} past-year question${lib.total === 1 ? '' : 's'} for your institute's exams. They are not copied into your bank; the paper only points at them, and they follow the same no-repeat rules.`))) : null;
  const tplSelect = h('select', {}, state.templates.map((t) => h('option', { value: t.id }, t.name)));
  const title = h('input', { type: 'text', value: `${ws.subject} ${ws.batch} test` });
  // A paper for an exam uses the exam's format; finalizing it submits it to the admin.
  const examSelect = h('select', {}, h('option', { value: '' }, 'Not for an exam'),
    open.map((s) => h('option', { value: s.id }, `${s.exam} (${s.exam_date})`)));
  const examNote = h('div', { class: 'hint' });
  // The pattern's preset and the sections that are on (patterns with toggles). An exam fixes both.
  let preset = '';
  let onList = null;
  const examSec = () => open.find((s) => String(s.id) === examSelect.value);
  function applyExam() {
    const sec = examSec();
    tplSelect.disabled = !!sec;
    if (sec) {
      if (state.templates.some((t) => t.id === sec.template_id)) tplSelect.value = String(sec.template_id);
      title.value = `${sec.exam}: ${ws.subject}`;
      preset = sec.layout && sec.layout.preset !== null && sec.layout.preset !== undefined ? String(sec.layout.preset) : '';
      onList = sec.layout && sec.layout.on ? sec.layout.on : null;
    } else if (tplSelect.disabled === false && examSelect.dataset.was) {
      preset = ''; onList = null;  // leaving an exam: back to the plain pattern
    }
    examSelect.dataset.was = sec ? '1' : '';
    examNote.textContent = sec ? `Uses the exam's format (${sec.template}${sec.preset ? ', ' + sec.preset : ''}). Finalizing the paper submits it to your admin.` : '';
  }
  if (sectionParam && open.some((s) => String(s.id) === String(sectionParam))) examSelect.value = String(sectionParam);
  const seed = h('input', { type: 'number', placeholder: 'Leave empty for a random draw' });
  const rowsBox = h('div');
  const prioBox = h('div', { class: 'stack' });
  const availBox = h('div', { class: 'avail' });
  const err = h('div', { class: 'error', role: 'alert' });
  const picks = new Map();
  const prios = new Map();  // topic id -> 1 low, 2 normal, 3 high
  let rows = [];

  const typeStats = (tid, qtype) => (byTopic[tid] || {})[qtype] || { fresh: 0, used: 0, levels: { 1: 0, 2: 0, 3: 0 } };
  const total = (tid, qtype) => { const t = typeStats(tid, qtype); return t.fresh + t.used; };
  const levelTotal = (tid, qtype, level) => (typeStats(tid, qtype).levels || {})[level] || 0;

  // Topics by chapter (Unsorted and topics outside the institute's exams cannot be used). A chapter box picks
  // all of its topics that have questions; chapters with no questions yet are tucked away below.
  const chapters = new Map();
  ws.topics.filter((t) => t.active && t.kind !== 'unsorted').forEach((t) => {
    const label = t.chapter || (t.kind === 'custom' ? 'Your own topics' : 'Other');
    if (!chapters.has(label)) chapters.set(label, []);
    chapters.get(label).push(t);
  });
  const hasQs = (tid) => Object.values(byTopic[tid] || {}).some((x) => x.fresh + x.used > 0);
  function topicPick(t) {
    const ty = byTopic[t.id] || {};
    const has = hasQs(t.id);
    const s = (k) => (ty[k] ? ty[k].fresh : 0);
    const extras = (s('matrix') ? `, ${s('matrix')} matrix` : '') + (s('comprehension') ? `, ${s('comprehension')} paragraph${s('comprehension') === 1 ? '' : 's'}` : '');
    const cb = h('input', { type: 'checkbox', disabled: !has, onchange: () => { paintPriorities(); updateAvail(); paintChapters(); } });
    picks.set(t.id, cb);
    return h('label', { class: 'topic-pick' + (has ? '' : ' off') }, cb, h('span', { class: 'grow' },
      h('strong', {}, t.name),
      h('div', { class: 'small muted' }, has
        ? `${s('mcq_single')} single, ${s('mcq_multi')} multiple, ${s('numerical')} numerical${extras} fresh`
        : 'no questions yet')));
  }
  const chapterBoxes = [];
  function chapterBlock(label, ts) {
    const grid = h('div', { class: 'topics-grid' }, ts.map(topicPick));
    const usable = ts.filter((t) => hasQs(t.id)).map((t) => t.id);
    const all = h('input', { type: 'checkbox', disabled: !usable.length, 'aria-label': 'Whole chapter: ' + label, onchange: () => {
      usable.forEach((tid) => { picks.get(tid).checked = all.checked; });
      paintPriorities(); updateAvail(); paintChapters();
    } });
    chapterBoxes.push({ all, usable });
    return h('fieldset', { class: 'chapter-pick' }, h('legend', {}, h('label', { class: 'row', style: 'margin:0' }, all, h('span', {}, label))), grid);
  }
  function paintChapters() {
    chapterBoxes.forEach(({ all, usable }) => {
      const n = usable.filter((tid) => picks.get(tid).checked).length;
      all.checked = !!usable.length && n === usable.length;
      all.indeterminate = n > 0 && n < usable.length;
    });
  }
  const withQs = [...chapters].filter(([, ts]) => ts.some((t) => hasQs(t.id)));
  const without = [...chapters].filter(([, ts]) => !ts.some((t) => hasQs(t.id)));
  const topicBox = h('div', { class: 'stack' },
    withQs.length ? withQs.map(([label, ts]) => chapterBlock(label, ts)) : h('p', { class: 'muted' }, 'No questions in the bank yet.'),
    without.length ? h('details', {}, h('summary', { class: 'muted' }, `${without.length} chapter${without.length === 1 ? '' : 's'} with no questions yet`),
      h('div', { class: 'stack', style: 'margin-top:.6rem' }, without.map(([label, ts]) => chapterBlock(label, ts)))) : null);

  function spec() {
    const sec = examSec();
    if (sec && sec.template_spec) return sec.template_spec;  // the exam's format, even one no longer offered
    const t = state.templates.find((x) => x.id === Number(tplSelect.value));
    return t ? t.spec : { sections: [] };
  }
  const resolved = () => resolvePattern(spec(), ws.subject_key, preset, onList);
  function selectedTopics() { return [...picks].filter(([, cb]) => cb.checked).map(([id]) => id); }

  const PRIORITIES = [[1, 'Low'], [2, 'Normal'], [3, 'High']];
  function priorityPicker(tid) {
    const current = prios.get(tid) || 2;
    const box = h('div', { class: 'seg', role: 'group', 'aria-label': 'Priority' });
    const buttons = PRIORITIES.map(([value, label]) => h('button', { type: 'button', class: 'seg-btn',
      'aria-pressed': String(value === current),
      onclick: () => {
        prios.set(tid, value);
        buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(PRIORITIES[i][0] === value)));
      } }, label));
    box.append(...buttons);
    return box;
  }
  function paintPriorities() {
    const chosen = selectedTopics();
    if (!chosen.length) {
      prioBox.replaceChildren(h('p', { class: 'muted small' }, 'Choose at least one topic in step 1.'));
      return;
    }
    prioBox.replaceChildren(...chosen.map((tid) => {
      const t = ws.topics.find((x) => x.id === tid);
      return h('div', { class: 'row spread',
        style: 'border:1px solid var(--line);border-radius:14px;padding:.5rem .9rem' },
      h('span', { style: 'font-weight:600' }, t.name), priorityPicker(tid));
    }));
  }

  // The format's difficulty mix decides the starting numbers in step 3.
  function splitMix(n, mix) {
    const weights = [1, 2, 3].map((k) => Number((mix || {})[k]) || 0);
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    const raw = weights.map((w) => (n * w) / sum);
    const base = raw.map(Math.floor);
    let left = n - base.reduce((a, b) => a + b, 0);
    const order = [0, 1, 2].sort((a, b) => (raw[b] - base[b]) - (raw[a] - base[a]));
    for (let i = 0; left > 0 && i < 3; i += 1) { base[order[i]] += 1; left -= 1; }
    return base;
  }

  const layoutBox = h('div', { class: 'stack' });
  function drawLayout() {
    const sp = spec();
    const locked = !!examSec();
    const parts = [];
    if ((sp.presets || []).length) {
      const pick = h('select', { disabled: locked, 'aria-label': 'Paper preset', onchange: () => { preset = pick.value; onList = null; drawSections(); } },
        h('option', { value: '' }, 'All sections (standard)'), sp.presets.map((p, i) => h('option', { value: String(i) }, p.name)));
      pick.value = preset;
      parts.push(field('Preset', pick, 'Fills the sections, counts and marks of that year\'s official paper. Switch sections on or off below.'));
    }
    layoutBox.replaceChildren(...parts);
  }

  function toggleSection(idx, turnOn) {
    const now = resolved().filter((x) => x.on).map((x) => x.idx);
    const next = turnOn ? [...new Set(now.concat([idx]))] : now.filter((i) => i !== idx);
    if (!next.length) { toast('Keep at least one section on.', true); drawSections(); return; }
    onList = next.sort((a, b) => a - b);
    drawSections();
  }

  function drawSections() {
    rows = [];
    const s = spec();
    const secs = resolved();
    const locked = !!examSec();
    const toggles = !!s.toggles;
    const tbody = h('tbody');
    secs.forEach((sec) => {
      const sw = toggles ? h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: sec.on, disabled: locked,
        'aria-label': `${sec.name} on or off`, onchange: (e) => toggleSection(sec.idx, e.target.checked) }) : null;
      if (!sec.on) {
        tbody.append(h('tr', { class: 'sec-off' }, toggles ? h('td', {}, sw) : null, h('td', {}, h('strong', {}, sec.name)),
          h('td', { class: 'small muted' }, SECTION_TYPE[sec.qtype]), h('td', { colspan: 4, class: 'small muted' }, 'Off'),
          h('td', { class: 'small muted' }, marksLine(sec))));
        return;
      }
      const start = splitMix(sec.count, s.difficulty_mix);
      const nums = start.map((value, k) => h('input', { type: 'number', min: 0, max: 200, value,
        'aria-label': `${sec.name}: ${LEVEL[k + 1].toLowerCase()} ${sec.qtype === 'comprehension' ? 'paragraphs' : 'questions'}`, oninput: updateAvail }));
      const totalCell = h('span', { class: 'diff-total' }, start.reduce((a, b) => a + b, 0));
      rows.push({ idx: sec.idx, sec, nums, totalCell });
      tbody.append(h('tr', {}, toggles ? h('td', {}, sw) : null, h('td', {}, h('strong', {}, sec.name)),
        h('td', { class: 'small muted' }, SECTION_TYPE[sec.qtype] + (sec.qtype === 'comprehension' ? ` (about ${perUnit(sec)} questions each)` : '')),
        nums.map((n) => h('td', {}, n)), h('td', {}, totalCell),
        h('td', { class: 'small muted' }, marksLine(sec))));
    });
    const heads = (toggles ? ['On'] : []).concat(['Section', 'Type', 'Easy', 'Medium', 'Hard', 'Total', 'Marking']);
    drawLayout();
    rowsBox.replaceChildren(layoutBox, h('div', { style: 'overflow-x:auto' }, h('table', {},
      h('thead', {}, h('tr', {}, heads.map((x) => h('th', {}, x)))), tbody)),
    h('p', { class: 'pattern-total' }, totalLine),
    h('p', { class: 'hint' }, 'The paper takes exactly these numbers when the bank has them.'
      + (toggles ? ' Switching a section off moves its questions to the sections still on, so the paper keeps its size.' : '')
      + (secs.some((x) => x.on && x.qtype === 'comprehension') ? ' In a paragraph section the numbers count paragraphs, and each paragraph brings all of its questions.' : '')));
    updateAvail();
  }
  const totalLine = h('span');

  function readRow(i) {
    return rows[i].nums.map((n) => Math.max(0, Math.floor(Number(n.value) || 0)));
  }

  function updateAvail() {
    const chosen = selectedTopics();
    let qs = 0, marks = 0;
    rows.forEach((row, i) => {
      const n = readRow(i).reduce((a, b) => a + b, 0);
      row.totalCell.textContent = n;
      qs += n * perUnit(row.sec);
      marks += n * perUnit(row.sec) * row.sec.marks;
    });
    const about = rows.some((r) => r.sec.qtype === 'comprehension') ? 'about ' : '';
    totalLine.textContent = `Total: ${about}${qs} question${qs === 1 ? '' : 's'}, ${about}${marks} marks.`;
    if (!chosen.length) {
      availBox.replaceChildren(h('div', {}, 'Choose topics to see how many questions the bank can supply.'));
      return;
    }
    availBox.replaceChildren(...rows.map(({ sec }, i) => {
      const counts = readRow(i);
      const want = counts.reduce((a, b) => a + b, 0);
      const cap = chosen.reduce((s, tid) => s + total(tid, sec.qtype), 0);
      const levelCap = [1, 2, 3].map((lv) => chosen.reduce((s, tid) => s + levelTotal(tid, sec.qtype, lv), 0));
      const short = [1, 2, 3].filter((lv) => counts[lv - 1] > levelCap[lv - 1]);
      const unit = sec.qtype === 'comprehension' ? ' paragraph' + (want === 1 ? '' : 's') : '';
      let line = `${sec.name}: ${want}${unit} wanted, ${cap} available`;
      if (want > cap) line += ' \u2014 the paper will be short';
      else if (short.length) line += ` \u2014 not enough ${short.map((lv) => LEVEL[lv].toLowerCase()).join(' or ')} questions`;
      return h('div', { class: short.length || want > cap ? 'bad' : '' }, line + '.');
    }));
  }

  tplSelect.addEventListener('change', () => { preset = ''; onList = null; drawSections(); paintPriorities(); });
  examSelect.addEventListener('change', () => { applyExam(); drawSections(); paintPriorities(); });
  applyExam();
  drawSections();
  paintPriorities();

  body.append(h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    const topic_ids = selectedTopics();
    if (!topic_ids.length) { err.textContent = 'Choose at least one topic in step 1.'; return; }
    const cnt = {}, levels = {};
    rows.forEach((row, i) => {
      const nums = readRow(i);
      levels[row.idx] = { easy: nums[0], medium: nums[1], hard: nums[2] };
      cnt[row.idx] = nums.reduce((a, b) => a + b, 0);
    });
    const layout = { preset: preset === '' ? null : Number(preset), on: spec().toggles ? resolved().filter((x) => x.on).map((x) => x.idx) : null };
    if (!Object.values(cnt).some((n) => n > 0)) { err.textContent = 'Ask for at least one question in step 3.'; return; }
    const priorities = {};
    topic_ids.forEach((tid) => { priorities[tid] = prios.get(tid) || 2; });
    try {
      const r = await api('POST', `/api/ws/${ws.id}/generate`, { template_id: Number(tplSelect.value), topic_ids,
        counts: cnt, levels, layout, priorities, title: title.value, seed: seed.value === '' ? null : Number(seed.value), library: useLib,
        exam_section_id: examSelect.value ? Number(examSelect.value) : null });
      location.hash = '#/paper/' + r.paper_id;
    } catch (e) { err.textContent = e.message; }
  } },
  h('h2', {}, 'Make a paper'),
  h('p', { class: 'muted' }, 'Three steps: the topics, how much each topic matters, then how many easy, medium and hard questions you want.'),
  open.length ? h('div', {}, field('For exam', examSelect), examNote) : null,
  h('div', { class: 'grid2' }, field('Paper format', tplSelect, 'Formats are set up by your admin.'), field('Title', title)),
  h('section', { class: 'step' }, h('div', { class: 'step-head' },
    h('span', { class: 'step-no' }, '1'), h('h2', {}, 'Choose topics'),
    h('div', { class: 'row', style: 'margin-left:auto' },
      h('button', { class: 'btn small', type: 'button', onclick: () => { picks.forEach((cb) => { if (!cb.disabled) cb.checked = true; }); paintPriorities(); updateAvail(); paintChapters(); } }, 'Select all'),
      h('button', { class: 'btn small', type: 'button', onclick: () => { picks.forEach((cb) => { cb.checked = false; }); paintPriorities(); updateAvail(); paintChapters(); } }, 'Clear'))),
    libToggle, topicBox),
  h('section', { class: 'step' }, h('div', { class: 'step-head' },
    h('span', { class: 'step-no' }, '2'), h('h2', {}, 'Topic priority'),
    h('span', { class: 'muted' }, 'A high-priority topic takes more of the paper than a low one. Equal priorities spread evenly.')),
    prioBox),
  h('section', { class: 'step' }, h('div', { class: 'step-head' },
    h('span', { class: 'step-no' }, '3'), h('h2', {}, 'How many easy, medium and hard questions')),
    rowsBox),
  availBox,
  h('details', {}, h('summary', {}, 'Advanced'), field('Draw number (seed)', seed, 'The same number on the same bank gives the same paper.')),
  err,
  h('div', {}, h('button', { class: 'btn primary', type: 'submit' }, 'Make draft paper'))));
}

// The shared PYQ library: read-only, for the institute's exams and this subject's syllabus topics. Questions are
// never copied into the bank; "Make a paper" can draw on them, and each one's state here is this workspace's.
async function tabLibrary(ws, body) {
  const filters = { topic: '', qtype: '', status: '', q: '' };
  const list = h('div');
  const count = h('span', { class: 'muted' });
  const more = h('button', { class: 'btn', type: 'button', hidden: true }, 'Show more');
  let offset = 0;
  let lastPassage = null;
  const examNames = ((state.licence && state.licence.exams) || []).map((e) => EXAM_SHORT[e] || e).join(', ');

  async function load(reset) {
    if (reset) { offset = 0; lastPassage = null; list.replaceChildren(); }
    const qs = new URLSearchParams({ limit: 30, offset });
    Object.entries(filters).forEach(([k, v]) => { if (v) qs.set(k, v); });
    const data = await attempt(() => api('GET', `/api/ws/${ws.id}/library?${qs}`));
    if (!data) return;
    if (!data.available) {
      list.replaceChildren(h('div', { class: 'card empty' }, 'The PYQ library is not set up yet. The platform owner loads it.'));
      count.textContent = '';
      return;
    }
    data.questions.forEach((q) => {
      if (q.passage_id && lastPassage !== q.passage_id) {
        lastPassage = q.passage_id;
        list.append(h('div', { class: 'q pcard' }, passageNode(q.passage_text, q.passage_figure_url)));
      } else if (!q.passage_id) lastPassage = null;
      list.append(libraryCard(ws, q));
    });
    offset += data.questions.length;
    more.hidden = offset >= data.total;
    count.textContent = data.total + (data.total === 1 ? ' question' : ' questions');
    if (!data.total) list.replaceChildren(h('div', { class: 'card empty' }, 'No library questions match.'));
  }
  more.onclick = () => load(false);
  const sel = (key, label, options) => h('select', { 'aria-label': label, onchange: (e) => { filters[key] = e.target.value; load(true); } },
    options.map(([v, l]) => h('option', { value: v }, l)));
  let timer;
  body.append(
    h('p', { class: 'muted' }, `Past-year questions of ${examNames || 'your exams'}, shared by every institute and kept by the platform. ` +
      'You cannot edit them, and they are not copied into your bank. Tick "Also use the PYQ library" on "Make a paper" to draw on them; ' +
      'what you use is tracked for this batch the same way as your own questions.'),
    h('div', { class: 'row', style: 'margin:1rem 0 0' },
      h('select', { 'aria-label': 'Topic', onchange: (e) => { filters.topic = e.target.value; load(true); } },
        h('option', { value: '' }, 'All topics'), topicOptions(Object.assign({}, ws, { topics: ws.topics.filter((t) => t.kind === 'master') }))),
      sel('qtype', 'Type', [['', 'All types']].concat(Object.entries(QTYPE), [['comprehension', 'Paragraph questions']])),
      sel('status', 'State', [['', 'Any state'], ['fresh', 'Fresh'], ['used', 'Used'], ['set_aside', 'Set aside']])),
    h('div', { class: 'row', style: 'margin:.8rem 0' }, h('div', { class: 'grow' },
      h('input', { type: 'search', placeholder: 'Search question text', 'aria-label': 'Search',
        oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { filters.q = e.target.value; load(true); }, 250); } })), count),
    list, h('div', { style: 'margin-top:1rem' }, more));
  await load(true);
}

function libraryCard(ws, q) {
  const letters = new Set(q.answer.split(','));
  const detail = h('div', { hidden: true },
    q.qtype === 'numerical' || q.qtype === 'matrix' ? h('div', { class: 'answer-line' }, 'Answer: ' + q.answer)
      : h('ul', { class: 'opts' }, q.options.map((o, i) => h('li', { class: letters.has('ABCD'[i]) ? 'correct' : '' },
        h('span', { class: 'opt-key' }, 'ABCD'[i] + '.'), mathText(o, 'span')))),
    solutionNode(q, q.solution_figure_url));
  const options = q.qtype === 'numerical' || q.qtype === 'matrix' ? null : h('ul', { class: 'opts' }, q.options.map((o, i) =>
    h('li', {}, h('span', { class: 'opt-key' }, 'ABCD'[i] + '.'), mathText(o, 'span'))));
  const toggle = h('button', { class: 'btn small', type: 'button', onclick: () => {
    detail.hidden = !detail.hidden; if (options) options.hidden = !detail.hidden; toggle.textContent = detail.hidden ? 'Show answer' : 'Hide answer';
  } }, 'Show answer');
  return h('article', { class: 'q' + (q.passage_id ? ' sub' : '') },
    h('div', { class: 'q-meta' }, q.passage_id ? chip('Question ' + q.passage_pos) : chip(topicName(ws, q.topic_id) || 'Topic'),
      chip(QTYPE[q.qtype]), chip(LEVEL[q.difficulty]), chip(STATUS[q.status], q.status),
      chip(q.source_ref || q.exams.map((e) => EXAM_SHORT[e] || e).join(', '), 'lib'),
      q.shift && !(q.source_ref || '').toLowerCase().includes(q.shift.toLowerCase()) ? chip(q.shift, 'lib') : null,
      q.times_used ? chip('used ' + q.times_used + 'x') : null),
    mathText(q.text, 'div', 'q-text'),
    q.qtype === 'matrix' ? matrixNode(q.left, q.right) : null,
    q.figure_url ? h('img', { class: 'fig', src: q.figure_url, alt: 'Figure for this question', loading: 'lazy' }) : null,
    options, detail, h('div', { class: 'q-actions' }, toggle));
}

async function tabPapers(ws, body) {
  const data = await api('GET', `/api/ws/${ws.id}/papers`);
  body.append(data.papers.length ? h('div', { class: 'card' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Paper', 'State', 'Questions', 'Replaced', 'Made on', ''].map((t) => h('th', {}, t)))),
    h('tbody', {}, data.papers.map((p) => h('tr', {},
      h('td', {}, h('strong', {}, p.title)), h('td', {}, chip(p.status === 'final' ? 'Final' : 'Draft', p.status)),
      h('td', {}, p.questions), h('td', {}, p.replacements), h('td', {}, fmtDate(p.created_at)),
      h('td', {}, h('a', { class: 'btn small', href: '#/paper/' + p.id }, 'Open')))))))
    : h('div', { class: 'card empty' }, 'No papers yet. Use "Make a paper" to create the first one.'));
}

/* ---------- a paper ---------- */
async function viewPaper(id, examId) {
  // examId: the admin's assembled exam paper, made from the submitted (finalized) subject papers
  const p = examId ? await api('GET', `/api/admin/exams/${examId}/paper`) : await api('GET', '/api/papers/' + id);
  const printQuery = examId ? `exam=${examId}` : `paper=${id}`;
  const isTeacher = state.user.role === 'teacher';
  const draft = p.status === 'draft' && isTeacher;
  const answersBox = h('input', { type: 'checkbox', checked: state.showAnswers, onchange: (e) => { state.showAnswers = e.target.checked; paintAnswers(); } });
  const sheet = h('div', { class: 'sheet' });
  let n = 0;
  function itemNode(it, number, withReplace) {
    const letters = new Set(it.answer.split(','));
    // the solution is for the teacher's view (and the answer key), never on the question paper itself
    const ans = h('div', { class: 'ans', hidden: true }, h('div', { class: 'answer-line' }, 'Answer: ' + it.answer),
      isTeacher ? solutionNode(it, it.solution_figure_url) : null);
    return h('div', { class: 'pq' }, h('div', { class: 'pq-no' }, number + '.'),
      h('div', { class: 'pq-body' },
        h('div', { class: 'q-meta' }, chip(it.topic), chip(LEVEL[it.difficulty]), it.part === 'next' ? chip('repeat: topic round restarted', 'set_aside') : null,
          it.source_kind === 'library' ? chip('PYQ library' + (it.source_ref && it.source_ref !== 'PYQ library' ? ': ' + it.source_ref : ''), 'lib') : it.source_ref ? chip('PYQ: ' + it.source_ref) : null),
        mathText(it.text, 'div', 'q-text'),
        it.qtype === 'matrix' ? matrixNode(it.left, it.right) : null,
        it.figure_url ? h('img', { class: 'fig', src: it.figure_url, alt: 'Figure for question ' + number }) : null,
        it.qtype === 'numerical' || it.qtype === 'matrix' ? null : h('ul', { class: 'opts' }, it.options.map((o, i) =>
          h('li', { 'data-letter': 'ABCD'[i], 'data-correct': letters.has('ABCD'[i]) ? '1' : '' }, h('span', { class: 'opt-key' }, 'ABCD'[i] + '.'), mathText(o, 'span')))),
        ans, withReplace ? replaceTools(it, 'Replace this question') : null));
  }
  function replaceTools(it, label) {
    if (!draft) return null;
    return h('div', { class: 'pq-tools' }, h('button', { class: 'btn small', type: 'button', onclick: async () => {
      const r = await attempt(() => api('POST', `/api/papers/${id}/replace`, { item_id: it.item_id }));
      if (!r) return;
      toast('Replaced. The old ' + (it.passage_id ? 'paragraph' : 'question') + ' is set aside' + (r.topic_changed ? ', and the new one comes from another selected topic.' : '.'));
      viewPaper(id);
    } }, label));
  }
  let subjectHead = null;
  p.sections.forEach((sec) => {
    if (!sec.items.length) return;
    if (sec.subject && sec.subject !== subjectHead) { subjectHead = sec.subject; sheet.append(h('h2', { class: 'subject-head' }, sec.subject)); }
    sheet.append(h('div', { class: 'sec-head' }, h('h2', {}, sec.name + ' (' + SECTION_TYPE[sec.qtype] + ')'),
      h('div', { class: 'small muted' }, marksLine(sec))));
    let group = null, groupId = null;
    sec.items.forEach((it) => {
      n += 1;
      if (!it.passage_id) { group = null; groupId = null; sheet.append(itemNode(it, n, true)); return; }
      if (groupId !== it.passage_id) {
        const ps = sec.passages[String(it.passage_id)];
        groupId = it.passage_id;
        group = h('div', { class: 'pgroup' }, passageNode(ps.text, ps.figure_url), replaceTools(it, 'Replace this paragraph'));
        sheet.append(group);
      }
      group.append(itemNode(it, n, false));
    });
  });
  function paintAnswers() {
    sheet.querySelectorAll('.ans').forEach((a) => { a.hidden = !state.showAnswers; });
    sheet.querySelectorAll('li[data-correct="1"]').forEach((li) => li.classList.toggle('correct', state.showAnswers));
  }
  const back = examId ? '#/admin/exams/' + examId : isTeacher ? '#/ws/' + p.workspace_id + '/papers' : '#/admin/workspaces';
  const exam = p.exam;
  const examBanner = !exam ? null : h('div', { class: 'banner', style: 'margin:.8rem 0' }, p.status === 'draft'
    ? `Made for the exam ${exam.name} (${exam.exam_date}). Finalizing this paper submits it to your admin.`
    : exam.submitted_paper === p.id ? `Submitted for the exam ${exam.name} (${exam.exam_date}).`
      : `Made for the exam ${exam.name}, which now has another paper.`);
  mount(shell(
    h('div', { class: 'crumbs' }, h('a', { href: back }, examId ? 'Exam' : isTeacher ? 'Papers' : 'Admin')),
    h('div', { class: 'row spread' }, h('div', {}, h('h1', {}, p.title),
      h('p', { class: 'muted' }, `${p.subject}, ${p.batch}. ${p.sections.reduce((s, x) => s + x.items.length, 0)} questions, ${p.total_marks} marks.` +
        (p.seed != null ? ` Draw number ${p.seed}.` : '') + (p.exam_date ? ` Exam on ${p.exam_date}.` : ''))),
    chip(p.status === 'final' ? 'Final' : 'Draft', p.status)),
    p.notes.length ? h('div', { class: 'banner', style: 'margin:.8rem 0' }, p.notes.join(' ')) : null,
    examBanner,
    p.library_hidden ? h('div', { class: 'banner', style: 'margin:.8rem 0' }, 'PYQ library questions in this paper are hidden while the institute\'s licence is not active. They come back when it is renewed.') : null,
    draft ? h('div', { class: 'banner', style: 'margin:.8rem 0' }, 'This is a draft. Replace any question you do not like, then finalize. Questions only count as used once you finalize.') : null,
    h('div', { class: 'row', style: 'margin:1rem 0' },
      draft ? h('button', { class: 'btn primary', type: 'button', onclick: () => finalizeDialog(p) }, 'Finalize paper') : null,
      h('a', { class: 'btn print-only-wide', href: `/print?${printQuery}&key=0`, target: '_blank', rel: 'noopener' }, 'Print question paper'),
      h('a', { class: 'btn print-only-wide', href: `/print?${printQuery}&key=1`, target: '_blank', rel: 'noopener' }, 'Print with answer key'),
      draft ? h('button', { class: 'btn danger', type: 'button', onclick: async () => {
        if (!confirm('Discard this draft? Questions you replaced stay set aside.')) return;
        if (await attempt(() => api('DELETE', '/api/papers/' + id))) { toast('Draft discarded.'); location.hash = '#/ws/' + p.workspace_id + '/generate'; }
      } }, 'Discard draft') : null,
      h('label', { style: 'margin:0 0 0 auto;display:flex;gap:.4rem;align-items:center;font-weight:400' }, answersBox, 'Show answers')),
    sheet));
  paintAnswers();
}

function finalizeDialog(p) {
  const count = p.sections.reduce((s, x) => s + x.items.length, 0);
  const dlg = openDialog('Finalize this paper?', h('div', { class: 'stack' },
    h('p', {}, `These ${count} questions will count as used for ${p.batch}, so they will not be picked again until the topic's other questions are used up. You cannot undo this.`),
    p.exam ? h('p', {}, h('strong', {}, `This submits the paper to your admin for ${p.exam.name}.`)) : null,
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        if (await attempt(() => api('POST', `/api/papers/${p.id}/finalize`))) { dlg.close(); toast('Paper finalized.'); await refreshWorkspaces(); viewPaper(p.id); }
      } }, 'Finalize'),
      h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Keep editing'))));
}

/* ---------- admin ---------- */
async function viewAdmin(tab, extra) {
  const data = await api('GET', '/api/admin/overview');
  data.extra = extra;
  const tabs = [['exams', 'Exams'], ['workspaces', 'Workspaces'], ['people', 'People'], ['subjects', 'Subjects and topics'], ['formats', 'Paper formats'], ['print', 'Printing']];
  const body = h('div');
  mount(shell(h('h1', {}, 'Admin'),
    h('p', { class: 'muted' }, 'You set up who teaches what. Question banks stay private to each teacher.'),
    h('nav', { class: 'tabs' }, tabs.map(([k, l]) => h('a', { href: '#/admin/' + k, 'aria-current': k === tab ? 'page' : null }, l))), body));
  await ({ exams: adminExams, workspaces: adminWorkspaces, people: adminPeople, subjects: adminSubjects, formats: adminFormats, print: adminPrint }[tab] || adminWorkspaces)(data, body);
}

const reloadAdmin = () => render();
const adminCall = async (fn, ok) => { const r = await attempt(fn); if (r) { if (ok) toast(ok); reloadAdmin(); } return r; };
const options = (rows, label) => rows.map((r) => h('option', { value: r.id }, label(r)));

function adminWorkspaces(d, body) {
  const teachers = d.users.filter((u) => u.role === 'teacher');
  const t = h('select', {}, options(teachers, (u) => u.name));
  const s = h('select', {}, options(d.subjects, (x) => x.name));
  const b = h('select', {}, options(d.batches, (x) => x.name));
  const newBatch = h('input', { type: 'text', placeholder: 'New batch name' });
  body.append(
    d.workspaces.length ? h('div', { class: 'card' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Workspace', 'Teacher', 'Questions', 'Fresh', 'Used', 'Set aside', 'Papers', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, d.workspaces.map((w) => h('tr', {}, h('td', {}, h('strong', {}, w.subject + ', ' + w.batch)), h('td', {}, w.teacher),
        h('td', {}, w.counts.total), h('td', {}, w.counts.fresh), h('td', {}, w.counts.used), h('td', {}, w.counts.set_aside), h('td', {}, w.papers),
        h('td', { class: 'row' },
          h('button', { class: 'btn small', type: 'button', onclick: () => finalPapersDialog(w) }, 'Final papers'),
          h('button', { class: 'btn small danger', type: 'button', onclick: () => confirm('Remove this empty workspace?') && adminCall(() => api('DELETE', '/api/admin/workspaces/' + w.id), 'Workspace removed.') }, 'Remove'))))))) : null,
    h('div', { class: 'grid2', style: 'margin-top:1.25rem;align-items:start' },
      h('form', { class: 'card', onsubmit: (ev) => { ev.preventDefault(); adminCall(() => api('POST', '/api/admin/workspaces', { teacher_id: Number(t.value), subject_id: Number(s.value), batch_id: Number(b.value) }), 'Workspace assigned.'); } },
        h('h2', { style: 'margin-bottom:1rem' }, 'Assign a teacher'), field('Teacher', t), field('Subject', s), field('Batch', b),
        h('button', { class: 'btn primary', type: 'submit' }, 'Assign')),
      h('form', { class: 'card', onsubmit: (ev) => { ev.preventDefault(); adminCall(() => api('POST', '/api/admin/batches', { name: newBatch.value }), 'Batch added.'); } },
        h('h2', { style: 'margin-bottom:1rem' }, 'Batches'), h('p', { class: 'muted' }, d.batches.map((x) => x.name).join(', ') || 'None yet.'),
        field('Add a batch', newBatch), h('button', { class: 'btn primary', type: 'submit' }, 'Add batch'))));
}

async function finalPapersDialog(w) {
  const r = await attempt(() => api('GET', `/api/ws/${w.id}/papers`));
  if (!r) return;
  const dlg = openDialog(w.subject + ', ' + w.batch, r.papers.length
    ? h('ul', {}, r.papers.map((p) => h('li', {}, h('a', { href: '#/paper/' + p.id, onclick: () => dlg.close() }, p.title), ' ', h('span', { class: 'muted small' }, fmtDate(p.finalized_at)))))
    : h('p', { class: 'muted' }, 'No finalized papers yet.'));
}

/* ---------- admin: exams (schedule, progress, the assembled paper) ---------- */
async function adminExams(d, body) {
  if (d.extra) return adminExam(d, body, Number(d.extra));
  const res = await api('GET', '/api/admin/exams');
  const list = res.exams.length ? h('div', { class: 'stack' }, res.exams.map((e) => h('a', { class: 'card exam-card', href: '#/admin/exams/' + e.id },
    h('div', { class: 'row spread' }, h('div', {}, h('h2', {}, e.name), h('div', { class: 'small muted' }, `${e.batch}, ${e.exam_date} (${examDay(e)}), format ${e.template}${e.preset ? ' (' + e.preset + ')' : ''}`)),
      e.complete ? chip('All sections in', 'final') : chip(`${e.submitted} of ${e.total} in`, e.days_left <= 1 && e.days_left >= 0 ? 'warn' : 'set_aside')),
    h('progress', { class: 'read', max: e.total || 1, value: e.submitted, 'aria-label': `${e.submitted} of ${e.total} sections submitted` }))))
    : h('div', { class: 'card empty' }, 'No exams yet.');
  body.append(h('div', { class: 'row spread', style: 'margin-bottom:1rem' },
    h('p', { class: 'muted', style: 'margin:0' }, 'An exam collects one paper per subject from the teachers. Reminders go out 7 days and 1 day before to anyone who has not submitted.'),
    h('button', { class: 'btn primary', type: 'button', onclick: () => examEditor(d, null) }, 'New exam')), list);
}

// Create an exam, or change its name, date and sections. Sections are the subject workspaces of one batch, in order.
function examEditor(d, exam) {
  const name = h('input', { type: 'text', required: true, value: exam ? exam.name : '', maxlength: 120, placeholder: 'For example Unit test 3' });
  const day = h('input', { type: 'date', required: true, value: exam ? exam.exam_date : '' });
  const duration = h('input', { type: 'text', maxlength: 40, value: exam ? exam.duration : '', placeholder: 'For example 3 hours' });
  const batch = h('select', { required: true, disabled: !!exam, value: exam ? exam.batch_id : '' }, h('option', { value: '' }, 'Choose a batch'), options(d.batches, (b) => b.name));
  const tpl = h('select', { required: true, disabled: !!exam, value: exam ? exam.template_id : '' }, h('option', { value: '' }, 'Choose a format'), options(state.templates, (t) => t.name));
  const layout = layoutPicker(() => (state.templates.find((t) => String(t.id) === String(tpl.value)) || {}).spec, exam ? exam.layout : null, !!exam);
  tpl.addEventListener('change', () => layout.paint());
  const secBox = h('div', { class: 'stack', style: 'gap:.3rem' });
  const err = h('div', { class: 'error', role: 'alert' });
  let order = exam ? exam.sections.map((s) => s.workspace_id) : [];
  const submitted = new Set(exam ? exam.sections.filter((s) => s.submitted).map((s) => s.workspace_id) : []);
  function paintSections() {
    const ws = d.workspaces.filter((w) => String(w.batch_id) === String(batch.value));
    if (!exam) order = order.filter((id) => ws.some((w) => w.id === id));
    const rows = [...order.map((id) => ws.find((w) => w.id === id)).filter(Boolean), ...ws.filter((w) => !order.includes(w.id))];
    put(secBox, ws.length ? rows.map((w) => {
      const on = order.includes(w.id);
      const i = order.indexOf(w.id);
      return h('div', { class: 'row sec-pick' },
        h('label', { class: 'grow', style: 'margin:0;font-weight:400' }, h('input', { type: 'checkbox', checked: on, disabled: submitted.has(w.id), onchange: (e) => {
          order = e.target.checked ? order.concat(w.id) : order.filter((x) => x !== w.id); paintSections();
        } }), ` ${w.subject} (${w.teacher})`, submitted.has(w.id) ? h('span', { class: 'small muted' }, ' submitted') : null),
        on ? h('button', { class: 'btn small', type: 'button', 'aria-label': 'Move ' + w.subject + ' up', disabled: i === 0, onclick: () => { order.splice(i - 1, 0, order.splice(i, 1)[0]); paintSections(); } }, '\u2191') : null,
        on ? h('button', { class: 'btn small', type: 'button', 'aria-label': 'Move ' + w.subject + ' down', disabled: i === order.length - 1, onclick: () => { order.splice(i + 1, 0, order.splice(i, 1)[0]); paintSections(); } }, '\u2193') : null);
    }) : h('p', { class: 'muted small' }, batch.value ? 'This batch has no subject workspaces yet. Assign them on the Workspaces tab.' : 'Choose the batch first.'));
  }
  batch.addEventListener('change', paintSections);
  paintSections();
  const dlg = openDialog(exam ? 'Change exam' : 'New exam', h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault(); err.textContent = '';
    try {
      if (exam) await api('PUT', '/api/admin/exams/' + exam.id, { name: name.value, exam_date: day.value, duration: duration.value, workspace_ids: order });
      else {
        const r = await api('POST', '/api/admin/exams', { name: name.value, exam_date: day.value, duration: duration.value, batch_id: Number(batch.value), template_id: Number(tpl.value), layout: layout.value(), workspace_ids: order });
        location.hash = '#/admin/exams/' + r.id;
      }
      dlg.close(); toast(exam ? 'Exam saved.' : 'Exam created. The teachers can see it now.'); render();
    } catch (e) { err.textContent = e.message; }
  } }, field('Name', name), h('div', { class: 'grid2' }, field('Date', day), field('Batch', batch)),
  field('Paper format', tpl, 'Every subject uses this format for its part of the paper.'), layout.el,
  field('Duration (optional)', duration, 'Printed on the first page. Left empty, the usual duration from Printing is used.'),
  h('div', { class: 'field' }, h('label', {}, 'Sections, in the order they appear in the paper'), secBox),
  err, h('button', { class: 'btn primary', type: 'submit' }, exam ? 'Save exam' : 'Create exam')));
}

async function adminExam(d, body, examId) {
  const e = await api('GET', '/api/admin/exams/' + examId);
  let order = e.sections.map((s) => s.id);
  const saveOrder = h('button', { class: 'btn small', type: 'button', hidden: true, onclick: () => adminCall(() => api('POST', `/api/admin/exams/${e.id}/order`, { section_ids: order }), 'Subject order saved.') }, 'Save this order');
  const list = h('ol', { class: 'exam-sections' });
  function paint() {
    put(list, order.map((sid, i) => {
      const s = e.sections.find((x) => x.id === sid);
      return h('li', {}, h('div', { class: 'grow' }, h('strong', {}, s.subject), h('span', { class: 'muted' }, ' ' + s.teacher),
        h('div', { class: 'small muted' }, s.submitted ? `Submitted: ${s.paper_title}` : s.drafts ? `Working on it (${s.drafts} draft${s.drafts === 1 ? '' : 's'})` : 'Not started')),
      s.submitted ? chip('In', 'final') : chip('Pending', 'set_aside'),
      s.submitted ? h('a', { class: 'btn small', href: '#/paper/' + s.paper_id }, 'View') : null,
      s.submitted ? h('button', { class: 'btn small', type: 'button', onclick: () => {
        const reason = prompt(`Ask ${s.teacher} for a new ${s.subject} paper? Add a note for them (optional):`, '');
        if (reason !== null) adminCall(() => api('POST', `/api/admin/exams/${e.id}/sections/${s.id}/return`, { reason }), 'Returned to the teacher.');
      } }, 'Return') : null,
      h('button', { class: 'btn small', type: 'button', 'aria-label': 'Move ' + s.subject + ' up', disabled: i === 0, onclick: () => { order.splice(i - 1, 0, order.splice(i, 1)[0]); saveOrder.hidden = false; paint(); } }, '\u2191'),
      h('button', { class: 'btn small', type: 'button', 'aria-label': 'Move ' + s.subject + ' down', disabled: i === order.length - 1, onclick: () => { order.splice(i + 1, 0, order.splice(i, 1)[0]); saveOrder.hidden = false; paint(); } }, '\u2193'));
    }));
  }
  paint();
  body.append(h('div', { class: 'crumbs' }, h('a', { href: '#/admin/exams' }, 'All exams')),
    h('div', { class: 'card stack' },
      h('div', { class: 'row spread' }, h('div', {}, h('h2', {}, e.name),
        h('div', { class: 'small muted' }, `${e.batch}, ${e.exam_date} (${examDay(e)})${e.duration ? ', ' + e.duration : ''}. Format ${e.template}${e.preset ? ' (' + e.preset + ')' : ''}, ${e.marks_per_section} marks per subject.`)),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', type: 'button', onclick: () => examEditor(d, e) }, 'Change'),
        h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
          if (!confirm('Delete this exam? Submitted papers stay with the teachers.')) return;
          if (await attempt(() => api('DELETE', '/api/admin/exams/' + e.id))) { location.hash = '#/admin/exams'; }
        } }, 'Delete'))),
      h('div', { class: 'row' }, h('strong', {}, `${e.submitted} of ${e.total} sections in`),
        h('progress', { class: 'read grow', max: e.total || 1, value: e.submitted, 'aria-label': 'Sections submitted' })),
      list, h('div', { class: 'row' }, saveOrder),
      e.complete
        ? h('div', { class: 'banner' }, h('div', { class: 'row spread' }, h('span', {}, 'Every section is in. The full paper is ready, with questions numbered straight through and one answer key.'),
          h('a', { class: 'btn primary', href: '#/exam/' + e.id }, 'Open the full paper')))
        : h('p', { class: 'hint' }, 'The full paper is put together when every section is in. Teachers who have not submitted are reminded 7 days and 1 day before the exam.')));
}

/* ---------- admin: the first page of printed papers ---------- */
async function adminPrint(d, body) {
  let tpl = await api('GET', '/api/print/template');
  const f = {
    institute_name: h('input', { type: 'text', maxlength: 120, value: tpl.institute_name }),
    show_logo: h('input', { type: 'checkbox', checked: tpl.show_logo }),
    duration: h('input', { type: 'text', maxlength: 40, value: tpl.duration, placeholder: 'For example 3 hours' }),
    layout: h('select', {}, h('option', { value: 'one', selected: tpl.layout === 'one' }, 'One column, full width'),
      h('option', { value: 'two', selected: tpl.layout === 'two' }, 'Two columns with a rule between')),
    own_page: h('input', { type: 'checkbox', checked: tpl.own_page }),
    instructions: h('textarea', { rows: 7, maxlength: 4000 }, tpl.instructions),
    extra_lines: h('textarea', { rows: 3 }, tpl.extra_lines.join('\n')),
  };
  const value = () => ({ institute_name: f.institute_name.value, show_logo: f.show_logo.checked, duration: f.duration.value,
    layout: f.layout.value, own_page: f.own_page.checked, instructions: f.instructions.value,
    extra_lines: f.extra_lines.value.split('\n').map((x) => x.trim()).filter(Boolean) });
  const preview = h('div', { class: 'fp-preview', 'aria-label': 'Preview of the first page' });
  const sample = { title: 'Unit test 3', batch: 'Batch A', subject: 'Physics, Chemistry, Mathematics', total_marks: 300,
    exam_date: new Date(Date.now() + 19800000).toISOString().slice(0, 10), sections: [
      { subject: 'Physics', name: 'Section A', marks: 4, items: new Array(20) }, { subject: 'Physics', name: 'Section B', marks: 4, items: new Array(5) },
      { subject: 'Chemistry', name: 'Section A', marks: 4, items: new Array(20) }, { subject: 'Chemistry', name: 'Section B', marks: 4, items: new Array(5) },
      { subject: 'Mathematics', name: 'Section A', marks: 4, items: new Array(20) }, { subject: 'Mathematics', name: 'Section B', marks: 4, items: new Array(5) }] };
  const paint = () => put(preview, firstPageNode(Object.assign({}, tpl, value()), sample, { ownPage: f.own_page.checked }));
  Object.values(f).forEach((el) => el.addEventListener('input', paint));
  Object.values(f).forEach((el) => el.addEventListener('change', paint));
  const logoState = h('div', { class: 'row' });
  const logoInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', class: 'visually-hidden', id: 'logo-file', onchange: async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try { tpl = await uploadFile('/api/admin/print/logo', file); toast('Logo saved.'); paintLogo(); paint(); } catch (err) { toast(err.message, true); }
  } });
  function paintLogo() {
    put(logoState, tpl.logo_url ? h('img', { class: 'logo-thumb', src: tpl.logo_url, alt: 'Current logo' }) : h('span', { class: 'muted small' }, 'No logo yet.'),
      h('label', { class: 'btn small', for: 'logo-file' }, tpl.logo_url ? 'Change logo' : 'Upload logo'),
      tpl.logo_url ? h('button', { class: 'btn small', type: 'button', onclick: async () => {
        tpl = await api('DELETE', '/api/admin/print/logo'); paintLogo(); paint();
      } }, 'Remove') : null);
  }
  paintLogo();
  const err = h('div', { class: 'error', role: 'alert' });
  body.append(h('div', { class: 'print-admin' },
    h('form', { class: 'card stack', onsubmit: async (ev) => {
      ev.preventDefault(); err.textContent = '';
      try { tpl = await api('PUT', '/api/admin/print/template', value()); toast('First page saved. Every paper printed from now on uses it.'); paint(); } catch (e) { err.textContent = e.message; }
    } },
    h('h2', {}, 'First page of every printed paper'),
    h('p', { class: 'muted small', style: 'margin:0' }, 'The exam name, date, batch, subjects and maximum marks come from the paper itself. Maximum marks are added up from its sections.'),
    field('Institute name', f.institute_name),
    h('div', { class: 'field' }, h('label', {}, 'Logo'), logoState, logoInput,
      h('label', { class: 'check' }, f.show_logo, ' Show the logo'), h('div', { class: 'hint' }, 'PNG, JPEG or WebP. It is printed at most 22 mm high.')),
    h('div', { class: 'grid2' }, field('Usual duration', f.duration, 'An exam can set its own.'), field('Usual layout', f.layout, 'You can switch it on the print page.')),
    h('label', { class: 'check' }, f.own_page, ' Put the first page on its own sheet, with the table of sections'),
    field('General instructions', f.instructions, 'One instruction per line. They are numbered for you.'),
    field('Extra lines', f.extra_lines, 'Optional, one per line, at most 8. For example Name: ________ or Roll number: ________.'),
    err, h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save first page'))),
    h('div', { class: 'stack' }, h('h2', { class: 'small muted', style: 'margin:0' }, 'Preview (a sample three-subject paper)'), preview)));
  paint();
}

// The admin signs out a person's remembered devices (a lost phone, a teacher who left).
async function devicesDialog(u) {
  const box = h('div');
  async function paint() {
    const res = await attempt(() => api('GET', `/api/admin/users/${u.id}/devices`));
    if (!res) return;
    put(box, deviceList(res.devices, async (dv) => {
      if (await attempt(() => api('DELETE', `/api/admin/users/${u.id}/devices/${dv.id}`))) { toast('Signed out.'); paint(); }
    }));
  }
  openDialog(`Devices of ${u.name}`, h('div', { class: 'stack' },
    h('p', { class: 'small muted', style: 'margin:0' }, 'Phones and computers where this person ticked "Keep me signed in". Signing one out ends its session at once.'),
    box,
    h('div', {}, h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
      if (!confirm(`Sign out every device of ${u.name}?`)) return;
      if (await attempt(() => api('DELETE', `/api/admin/users/${u.id}/devices`))) { toast('All devices signed out.'); paint(); render(); }
    } }, 'Sign out all'))));
  paint();
}

function adminPeople(d, body) {
  const f = { name: h('input', { type: 'text', required: true }), username: h('input', { type: 'text', required: true, autocomplete: 'off' }), password: h('input', { type: 'password', required: true, autocomplete: 'new-password' }),
    email: h('input', { type: 'email', autocomplete: 'off' }) };
  body.append(h('div', { class: 'card' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Name', 'Username', 'Role', 'E-mail for reminders', 'Signed-in devices', ''].map((x) => h('th', {}, x)))),
    h('tbody', {}, d.users.map((u) => h('tr', {}, h('td', {}, u.name), h('td', {}, u.username), h('td', {}, u.role),
      h('td', {}, u.email || h('span', { class: 'muted' }, 'none')),
      h('td', {}, u.devices ? h('button', { class: 'btn small', type: 'button', onclick: () => devicesDialog(u) }, `${u.devices} device${u.devices === 1 ? '' : 's'}`)
        : h('span', { class: 'muted' }, 'none')),
      h('td', { class: 'row' },
        h('button', { class: 'btn small', type: 'button', onclick: () => {
          const email = prompt('E-mail address for ' + u.name + ' (used when a reminder cannot be pushed to their phone; leave empty for none):', u.email || '');
          if (email !== null) adminCall(() => api('PUT', '/api/admin/users/' + u.id, { email }), 'E-mail saved.');
        } }, 'E-mail'),
        h('button', { class: 'btn small', type: 'button', onclick: () => {
          const pw = prompt('New password for ' + u.name + ' (at least 8 characters):');
          if (pw) adminCall(() => api('POST', `/api/admin/users/${u.id}/password`, { password: pw }), 'Password reset.');
        } }, 'Reset password'),
        h('button', { class: 'btn small danger', type: 'button', onclick: () => confirm('Delete ' + u.name + '?') && adminCall(() => api('DELETE', '/api/admin/users/' + u.id), 'Account deleted.') }, 'Delete'))))))),
  h('form', { class: 'card', style: 'margin-top:1.25rem;max-width:480px', onsubmit: (ev) => {
    ev.preventDefault();
    adminCall(() => api('POST', '/api/admin/users', { name: f.name.value, username: f.username.value, password: f.password.value, role: 'teacher', email: f.email.value }), 'Teacher account created.');
  } }, h('h2', { style: 'margin-bottom:1rem' }, 'New teacher account'), field('Full name', f.name), field('Username', f.username),
  field('Starting password', f.password, 'At least 8 characters. The teacher can change it after signing in.'),
  field('E-mail (optional)', f.email, 'For exam reminders when they do not reach the phone.'),
  h('button', { class: 'btn primary', type: 'submit' }, 'Create account')));
}

function adminSubjects(d, body) {
  const exams = ((state.licence && state.licence.exams) || []).map((e) => EXAM_SHORT[e] || e);
  body.append(h('p', { class: 'muted' }, 'Subjects and topics follow the official syllabus of your exams' + (exams.length ? ` (${exams.join(', ')})` : '') +
    '. Syllabus topics cannot be changed here. Add your own topics under a subject when you need them.'),
  h('div', { class: 'stack' }, d.subjects.map((s) => {
    const master = s.topics.filter((t) => t.kind === 'master');
    const custom = s.topics.filter((t) => t.kind === 'custom');
    const unsorted = s.topics.find((t) => t.kind === 'unsorted');
    const chapters = new Map();
    master.forEach((t) => { if (!chapters.has(t.chapter)) chapters.set(t.chapter, []); chapters.get(t.chapter).push(t); });
    const names = h('textarea', { placeholder: 'Your topics, one per line', 'aria-label': 'New topics for ' + s.name });
    const chapter = h('input', { type: 'text', placeholder: 'Chapter (optional)', 'aria-label': 'Chapter', list: 'chapters-' + s.id });
    return h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, s.name),
      unsorted && unsorted.questions ? chip(`${unsorted.questions} unsorted`, 'warn') : null),
    master.length ? h('details', { class: 'syllabus' },
      h('summary', {}, `Syllabus: ${master.filter((t) => t.active).length} topics in ${chapters.size} chapters`),
      [...chapters].map(([ch, ts]) => h('div', { class: 'syl-chapter' }, h('h3', {}, ch),
        h('ul', {}, ts.map((t) => h('li', { class: t.active ? '' : 'muted' }, t.name,
          t.questions ? h('span', { class: 'small muted' }, ` (${t.questions})`) : null,
          h('span', { class: 'exams' }, t.exams.map((e) => h('span', { class: 'chip tiny' + (t.active ? '' : ' off') }, EXAM_SHORT[e] || e))),
          t.active ? null : h('span', { class: 'small' }, ' not in your exams'))))))) : null,
    h('h3', { style: 'margin-top:1rem' }, 'Your own topics'),
    h('div', { class: 'row', style: 'margin:.5rem 0' }, custom.length ? custom.map((t) => h('span', { class: 'chip' }, (t.chapter ? t.chapter + ': ' : '') + t.name + (t.questions ? ` (${t.questions})` : ''), ' ',
      h('button', { type: 'button', class: 'btn small', style: 'padding:0 .35rem;margin-left:.2rem', 'aria-label': 'Remove ' + t.name, disabled: t.questions > 0,
        onclick: () => adminCall(() => api('DELETE', '/api/admin/topics/' + t.id), 'Topic removed.') }, '\u00d7'))) : h('span', { class: 'muted small' }, 'None yet.')),
    h('datalist', { id: 'chapters-' + s.id }, [...chapters.keys()].map((c) => h('option', { value: c }))),
    h('div', { class: 'stack', style: 'gap:.5rem' }, chapter, names),
    h('button', { class: 'btn small', style: 'margin-top:.5rem', type: 'button', onclick: () => adminCall(() => api('POST', '/api/admin/topics', { subject_id: s.id, name: names.value, chapter: chapter.value }), 'Topics added.') }, 'Add topics'));
  })));
}

// Built-in exam patterns come with the institute's package; only Full access adds its own.
// Preset and sections on/off for an exam: every subject's paper follows them.
function layoutPicker(getSpec, start, locked) {
  let preset = start && start.preset !== null && start.preset !== undefined ? String(start.preset) : '';
  let on = start && start.on ? start.on : null;
  const box = h('div', { class: 'stack', style: 'gap:.5rem' });
  function paint() {
    const sp = getSpec();
    if (!sp || (!(sp.presets || []).length && !sp.toggles)) { box.replaceChildren(); return; }
    const secs = resolvePattern(sp, null, preset, on);
    const pick = (sp.presets || []).length ? h('select', { disabled: locked, onchange: () => { preset = pick.value; on = null; paint(); } },
      h('option', { value: '' }, 'All sections (standard)'), sp.presets.map((p, i) => h('option', { value: String(i) }, p.name))) : null;
    if (pick) pick.value = preset;
    const switches = sp.toggles ? secs.map((x) => h('label', { class: 'check' }, h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: x.on, disabled: locked,
      onchange: (e) => {
        const now = secs.filter((y) => y.on).map((y) => y.idx);
        const next = e.target.checked ? now.concat([x.idx]) : now.filter((i) => i !== x.idx);
        if (!next.length) { toast('Keep at least one section on.', true); paint(); return; }
        on = next.sort((a, b) => a - b); paint();
      } }), ` ${x.name}`, h('span', { class: 'small muted' }, x.on ? ` \u2014 ${x.count} ${x.qtype === 'comprehension' ? 'paragraphs' : 'questions'}, +${x.marks}${x.negative ? '/\u2212' + x.negative : ''}` : ' \u2014 off'))) : [];
    const qs = secs.reduce((a, x) => a + (x.on ? x.count * perUnit(x) : 0), 0);
    const marks = secs.reduce((a, x) => a + (x.on ? x.count * perUnit(x) * x.marks : 0), 0);
    box.replaceChildren(pick ? field('Preset', pick, 'Sections, counts and marks of that year\'s official paper.') : '',
      sp.toggles ? h('div', { class: 'field' }, h('label', {}, 'Sections'), h('div', { class: 'switch-list' }, switches)) : '',
      h('p', { class: 'small muted' }, `Each subject: ${qs} questions, ${marks} marks${sp.subjects ? ' (some subjects differ)' : ''}.`));
  }
  paint();
  return { el: box, paint, value: () => ({ preset: preset === '' ? null : Number(preset), on: (getSpec() || {}).toggles && on ? on : null }) };
}

function patternSummary(t) {
  const secs = resolvePattern(t.spec, null, null, null);
  const items = secs.map((s) => h('li', {}, `${s.name}: ${s.count} ${s.qtype === 'comprehension' ? 'paragraph' + (s.count === 1 ? '' : 's') + ', each with its own questions' : QTYPE[s.qtype].toLowerCase()}, ${marksLine(s)}.`));
  const subjects = Object.entries(t.spec.subjects || {}).map(([k, v]) => {
    const ch = (v.sections || [])[0] || {};
    const bits = [ch.count ? `${ch.count} questions` : null, ch.marks ? `${ch.marks} marks each` : null].filter(Boolean).join(', ');
    return h('li', { class: 'muted' }, `${k[0].toUpperCase() + k.slice(1)}: ${bits}.`);
  });
  const presets = (t.spec.presets || []).length
    ? h('p', { class: 'small muted' }, 'Presets from the official papers: ' + t.spec.presets.map((p) => p.name).join(', ')
      + '. Teachers pick a preset and switch sections on or off; the questions of a section that is off go to the others.')
    : null;
  return [h('ul', {}, items, subjects), presets];
}

function adminFormats(d, body) {
  const custom = !state.licence || state.licence.custom_patterns !== false;
  const builtins = state.templates.filter((t) => t.builtin);
  const own = state.templates.filter((t) => !t.builtin);
  body.append(
    h('p', { class: 'muted', style: 'margin:0 0 1rem' }, 'A format describes one subject\'s part of a paper: its sections, question counts and marking.'),
    h('h2', { style: 'margin-bottom:.6rem' }, 'Exam patterns'),
    h('p', { class: 'small muted', style: 'margin-bottom:.8rem' }, `Included with your package${state.licence && state.licence.access_name ? ` (${state.licence.access_name})` : ''}, built in and kept up to date.`),
    h('div', { class: 'stack' }, builtins.map((t) => h('div', { class: 'card' },
      h('div', { class: 'row spread' }, h('h2', {}, t.name), h('span', { class: 'chip fresh' }, 'Built in')), patternSummary(t)))),
    h('div', { class: 'row spread', style: 'margin:1.6rem 0 .6rem' }, h('h2', {}, 'Your own patterns'),
      custom ? h('button', { class: 'btn primary', type: 'button', onclick: () => formatEditor(null) }, 'New format') : null),
    custom
      ? (own.length ? h('div', { class: 'stack' }, own.map((t) => h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, t.name),
        h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => formatEditor(t) }, 'Edit'),
          h('button', { class: 'btn small danger', type: 'button', onclick: () => confirm('Delete this format? Existing papers keep their layout.') && attempt(() => api('DELETE', '/api/admin/templates/' + t.id)).then(async () => { await loadMeta(); render(); }) }, 'Delete'))),
        patternSummary(t)))) : h('p', { class: 'muted' }, 'None yet.'))
      : h('div', { class: 'banner' }, 'Custom patterns are part of Full access. Your package includes the exam patterns above; ask the platform owner to upgrade for your own.'));
}

function formatEditor(tpl) {
  const spec = tpl ? tpl.spec : { difficulty_mix: { 1: .3, 2: .5, 3: .2 }, sections: [{ name: 'Section A', qtype: 'mcq_single', count: 10, marks: 4, negative: 1, partial: false, instructions: '' }] };
  const name = h('input', { type: 'text', required: true, value: tpl ? tpl.name : '' });
  const mix = [1, 2, 3].map((k) => h('input', { type: 'number', min: 0, step: 5, value: Math.round((spec.difficulty_mix[k] || 0) * 100) }));
  const rows = h('div', { class: 'stack' });
  const err = h('div', { class: 'error', role: 'alert' });
  function addRow(s) {
    const r = {
      name: h('input', { type: 'text', value: s.name, 'aria-label': 'Section name' }),
      qtype: h('select', { value: s.qtype, 'aria-label': 'Type' }, Object.entries(SECTION_TYPE).map(([k, l]) => h('option', { value: k }, l))),
      count: h('input', { type: 'number', min: 0, value: s.count }), marks: h('input', { type: 'number', min: 0, step: 'any', value: s.marks }),
      negative: h('input', { type: 'number', min: 0, step: 'any', value: s.negative }), partial: h('input', { type: 'checkbox', checked: s.partial }),
      instructions: h('input', { type: 'text', value: s.instructions || '' }),
    };
    const box = h('div', { class: 'card', style: 'padding:.8rem' }, h('div', { class: 'grid4' }, field('Section name', r.name), field('Type', r.qtype), field('How many', r.count), field('Marks each', r.marks)),
      h('div', { class: 'grid4' }, field('Minus marks', r.negative), h('div', { class: 'field' }, h('label', {}, 'Partial marking'), h('label', { style: 'font-weight:400;display:flex;gap:.4rem' }, r.partial, 'Allowed')), field('Instructions', r.instructions),
        h('div', { class: 'field' }, h('label', {}, '\u00a0'), h('button', { class: 'btn small danger', type: 'button', onclick: () => { rows.removeChild(box); box._r = null; } }, 'Remove section'))));
    box._r = r; rows.append(box);
  }
  spec.sections.forEach(addRow);
  const form = h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault(); err.textContent = '';
    const sections = [...rows.children].filter((b) => b._r).map((b) => ({ name: b._r.name.value, qtype: b._r.qtype.value, count: Number(b._r.count.value), marks: Number(b._r.marks.value),
      negative: Number(b._r.negative.value), partial: b._r.partial.checked, instructions: b._r.instructions.value }));
    const body = { name: name.value, spec: { difficulty_mix: { 1: Number(mix[0].value), 2: Number(mix[1].value), 3: Number(mix[2].value) }, sections } };
    try {
      if (tpl) await api('PUT', '/api/admin/templates/' + tpl.id, body); else await api('POST', '/api/admin/templates', body);
      dlg.close(); toast('Format saved.'); await loadMeta(); render();
    } catch (e) { err.textContent = e.message; }
  } }, field('Format name', name),
  h('p', { class: 'hint' }, 'For a paragraph section, "How many" counts paragraphs. Each paragraph brings all of its questions, and the marks apply to every one of them.'),
  h('div', {}, h('label', {}, 'Difficulty mix (share of questions)'), h('div', { class: 'grid4' }, field('Easy %', mix[0]), field('Medium %', mix[1]), field('Hard %', mix[2]))),
  rows, h('button', { class: 'btn small', type: 'button', onclick: () => addRow({ name: 'New section', qtype: 'mcq_single', count: 5, marks: 4, negative: 1, partial: false, instructions: '' }) }, 'Add a section'),
  err, h('button', { class: 'btn primary', type: 'submit' }, 'Save format'));
  const dlg = openDialog(tpl ? 'Edit format' : 'New format', form);
  dlg.style.width = 'min(900px, 96vw)';
}

/* ---------- start ---------- */
(async function boot() {
  try {
    takeSession(await api('GET', '/api/me'));
    if (state.user) await loadMeta();
  } catch (e) { /* show sign-in */ }
  render();
})();
