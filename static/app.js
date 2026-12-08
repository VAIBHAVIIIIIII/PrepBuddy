'use strict';
const app = document.getElementById('app');
const state = { user: null, workspaces: [], templates: [], showAnswers: false };

/* ---------- small helpers ---------- */
function toast(message, bad) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, message);
  document.body.append(t);
  setTimeout(() => t.remove(), bad ? 6500 : 3500);
}

async function attempt(fn) {
  try { return await fn(); } catch (e) {
    if (e.status === 401) { state.user = null; render(); } else toast(e.message, true);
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
      u ? h('span', { class: 'who' }, u.name + (u.role === 'admin' ? ' (admin)' : '')) : null,
      u ? h('button', { type: 'button', onclick: passwordDialog }, 'Change password') : null,
      u ? h('button', { type: 'button', onclick: logout }, 'Sign out') : null,
      themeButton())),
    h('main', {}, content),
  ];
}
function mount(...nodes) { app.replaceChildren(...nodes.flat()); window.scrollTo(0, 0); }

async function logout() {
  await attempt(() => api('POST', '/api/logout'));
  state.user = null;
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
      dlg.close(); toast('Password changed.');
    } catch (e) { err.textContent = e.message; }
  } }, field('Current password', cur), field('New password', nw, 'At least 8 characters.'), err,
  h('button', { class: 'btn primary', type: 'submit' }, 'Change password'));
  const dlg = openDialog('Change password', form);
}

/* ---------- sign in ---------- */
function viewLogin() {
  const user = h('input', { type: 'text', autocomplete: 'username', required: true });
  const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const err = h('div', { class: 'error', role: 'alert' });
  const form = h('form', { class: 'card login', onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    try {
      state.user = (await api('POST', '/api/login', { username: user.value, password: pass.value })).user;
      await loadMeta();
      location.hash = '#/';
      render();
    } catch (e) { err.textContent = e.message; }
  } }, h('h1', {}, 'Sign in'), h('p', { class: 'muted' }, 'Use the account your admin created for you.'),
  field('Username', user), field('Password', pass), err,
  h('button', { class: 'btn primary', type: 'submit' }, 'Sign in'));
  mount(shell(form));
  user.focus();
}

/* ---------- router ---------- */
async function render() {
  if (!state.user) return viewLogin();
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  try {
    if (parts[0] === 'paper') return await viewPaper(Number(parts[1]));
    if (state.user.role === 'admin') return await viewAdmin(parts[0] === 'admin' ? parts[1] || 'workspaces' : 'workspaces');
    if (parts[0] === 'ws') return await viewWorkspace(Number(parts[1]), parts[2] || 'bank');
    return viewHome();
  } catch (e) {
    if (e.status === 401) { state.user = null; return viewLogin(); }
    mount(shell(h('div', { class: 'card' }, h('h2', {}, 'This page could not load'), h('p', {}, e.message),
      h('a', { class: 'btn', href: '#/' }, 'Back to start'))));
  }
}
window.addEventListener('hashchange', render);

/* ---------- teacher home ---------- */
function viewHome() {
  const list = state.workspaces;
  mount(shell(
    h('h1', {}, 'Your workspaces'),
    h('p', { class: 'muted' }, 'A workspace is one subject for one batch. Its questions and papers belong to you alone.'),
    list.length ? h('div', { class: 'card', style: 'margin-top:1rem' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Workspace', 'Questions', 'Fresh', 'Used', 'Set aside', 'Papers', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, list.map((w) => h('tr', {},
        h('td', {}, h('strong', {}, w.subject + ', ' + w.batch)),
        h('td', {}, w.counts.total),
        h('td', {}, h('span', { class: 'n fresh' }, w.counts.fresh)),
        h('td', {}, h('span', { class: 'n used' }, w.counts.used)),
        h('td', {}, h('span', { class: 'n set_aside' }, w.counts.set_aside)),
        h('td', {}, w.papers),
        h('td', {}, h('a', { class: 'btn small', href: '#/ws/' + w.id + '/bank' }, 'Open')))))))
      : h('div', { class: 'card empty', style: 'margin-top:1rem' }, 'No workspace is assigned to you yet. Ask your admin to assign you a subject and batch.')));
}

/* ---------- workspace ---------- */
async function viewWorkspace(id, tab) {
  const ws = state.workspaces.find((w) => w.id === id);
  if (!ws) {
    return mount(shell(h('div', { class: 'card' }, h('p', {}, 'That workspace is not assigned to you.'), h('a', { class: 'btn', href: '#/' }, 'Back'))));
  }
  const tabs = [['bank', 'Questions'], ['add', 'Add questions'], ['generate', 'Make a paper'], ['papers', 'Papers']];
  const body = h('div');
  mount(shell(
    h('div', { class: 'crumbs' }, h('a', { href: '#/' }, 'Workspaces')),
    h('h1', {}, ws.subject + ', ' + ws.batch),
    h('nav', { class: 'tabs', 'aria-label': 'Workspace sections' }, tabs.map(([key, label]) =>
      h('a', { href: '#/ws/' + id + '/' + key, 'aria-current': key === tab ? 'page' : null }, label))),
    body));
  const views = { bank: tabBank, add: tabAdd, generate: tabGenerate, papers: tabPapers };
  await (views[tab] || tabBank)(ws, body);
}

function statCell(t) {
  if (!t) return h('td', { class: 'muted' }, '-');
  return h('td', {}, h('span', { class: 'n fresh', title: 'Fresh' }, t.fresh), ' ',
    h('span', { class: 'n used', title: 'Used' }, t.used), ' ', h('span', { class: 'n set_aside', title: 'Set aside' }, t.set_aside));
}

async function tabBank(ws, body) {
  let stats = await api('GET', `/api/ws/${ws.id}/stats`);
  const filters = { topic: '', qtype: '', status: '', q: '' };
  const list = h('div');
  const more = h('button', { class: 'btn', type: 'button', hidden: true }, 'Show more');
  const count = h('span', { class: 'muted' });
  let offset = 0;

  async function load(reset) {
    if (reset) { offset = 0; list.replaceChildren(); }
    const qs = new URLSearchParams({ limit: 30, offset });
    Object.entries(filters).forEach(([k, v]) => { if (v) qs.set(k, v); });
    const data = await attempt(() => api('GET', `/api/ws/${ws.id}/questions?${qs}`));
    if (!data) return;
    data.questions.forEach((q) => list.append(questionCard(ws, q, () => load(true))));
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
        h('thead', {}, h('tr', {}, ['Topic', 'Single correct', 'Multiple correct', 'Numerical'].map((t) => h('th', {}, t)))),
        h('tbody', {}, stats.topics.map((t) => h('tr', {}, h('td', {}, t.topic),
          statCell(t.types.mcq_single), statCell(t.types.mcq_multi), statCell(t.types.numerical))))))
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
  let timer;
  const search = h('input', { type: 'search', placeholder: 'Search question text', 'aria-label': 'Search',
    oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { filters.q = e.target.value; load(true); }, 250); } });

  body.append(
    h('details', { class: 'card', open: true },
      h('summary', {}, h('strong', {}, 'Bank health by topic')),
      statsBox),
    h('div', { class: 'row spread', style: 'margin:1.2rem 0 0' },
      h('div', { class: 'row' },
        sel('topic', [['', 'All topics']].concat(ws.topics.map((t) => [t.id, t.name]))),
        sel('qtype', [['', 'All types'], ['mcq_single', 'Single correct'], ['mcq_multi', 'Multiple correct'], ['numerical', 'Numerical']]),
        sel('status', [['', 'Any state'], ['fresh', 'Fresh'], ['used', 'Used'], ['set_aside', 'Set aside']])),
      h('div', { class: 'row', style: 'margin-left:auto' }, aiNote, tagBtn)),
    h('div', { class: 'row', style: 'margin:.8rem 0' }, h('div', { class: 'grow' }, search), count),
    list, h('div', { style: 'margin-top:1rem' }, more));
  await load(true);
}

function questionCard(ws, q, reload) {
  const letters = new Set(q.answer.split(','));
  const detail = h('div', { hidden: true },
    q.qtype === 'numerical'
      ? h('div', { class: 'answer-line' }, 'Answer: ' + q.answer)
      : h('ul', { class: 'opts' }, q.options.map((o, i) => h('li', { class: letters.has('ABCD'[i]) ? 'correct' : '' },
        h('span', { class: 'opt-key' }, 'ABCD'[i] + '.'), mathText(o, 'span')))),
    q.solution ? h('div', { class: 'small muted', style: 'margin-top:.5rem' }, 'Solution: ', mathText(q.solution, 'span')) : null);
  const toggle = h('button', { class: 'btn small', type: 'button', onclick: () => {
    detail.hidden = !detail.hidden; toggle.textContent = detail.hidden ? 'Show answer' : 'Hide answer';
  } }, 'Show answer');
  return h('article', { class: 'q' },
    h('div', { class: 'q-meta' }, chip(q.topic), chip(QTYPE[q.qtype]), chip(LEVEL[q.difficulty]), chip(STATUS[q.status], q.status),
      q.difficulty_auto ? chip('Gemini', 'ai') : null,
      q.times_used ? chip('used ' + q.times_used + 'x') : null),
    mathText(q.text, 'div', 'q-text'), detail,
    h('div', { class: 'q-actions' }, toggle,
      h('button', { class: 'btn small', type: 'button', onclick: () => {
        const dlg = openDialog('Edit question', questionForm(ws, q, async () => { dlg.close(); toast('Question saved.'); reload(); }));
      } }, 'Edit'),
      h('button', { class: 'btn small danger', type: 'button', onclick: async () => {
        if (!confirm('Delete this question from the bank?')) return;
        if (await attempt(() => api('DELETE', `/api/ws/${ws.id}/questions/${q.id}`))) { toast('Question deleted.'); await refreshWorkspaces(); reload(); }
      } }, 'Delete')));
}

function questionForm(ws, q, onSaved) {
  const v = q || { topic_id: '', qtype: 'mcq_single', difficulty: 'auto', text: '', options: ['', '', '', ''], answer: '', solution: '' };
  const topic = h('select', { required: true, value: v.topic_id }, h('option', { value: '' }, 'Choose a topic'),
    ws.topics.map((t) => h('option', { value: t.id }, t.name)));
  const qtype = h('select', { value: v.qtype }, Object.entries(QTYPE).map(([k, l]) => h('option', { value: k }, l)));
  const diff = h('select', { value: v.difficulty }, [['auto', 'Auto (Gemini)']]
    .concat(Object.entries(LEVEL)).map(([k, l]) => h('option', { value: k }, l)));
  const text = h('textarea', { required: true, value: v.text, placeholder: 'Write the question. Put formulas between dollar signs, like $v = u + at$.' });
  const opts = [0, 1, 2, 3].map((i) => h('input', { type: 'text', value: v.options[i], 'aria-label': 'Option ' + 'ABCD'[i] }));
  const optBox = h('div', { class: 'grid2' }, opts.map((o, i) => field('Option ' + 'ABCD'[i], o)));
  const answer = h('input', { type: 'text', value: v.answer, required: true });
  const answerField = field('Correct answer', answer);
  const hintEl = answerField.querySelector('.hint') || answerField.appendChild(h('div', { class: 'hint' }));
  const solution = h('textarea', { value: v.solution, placeholder: 'Optional: short worked solution for the answer key.' });
  const preview = h('div', { class: 'preview', 'aria-live': 'polite' });
  const err = h('div', { class: 'error', role: 'alert' });

  function sync() {
    const t = qtype.value;
    optBox.hidden = t === 'numerical';
    hintEl.textContent = t === 'mcq_single' ? 'One letter: A, B, C or D.' : t === 'mcq_multi' ? 'One or more letters, like A,C.' : 'A number, like 12.5';
    preview.replaceChildren(mathText(text.value || 'Preview appears here.'),
      t === 'numerical' ? null : h('ul', { class: 'opts' }, opts.map((o, i) => h('li', {}, h('span', { class: 'opt-key' }, 'ABCD'[i] + '.'), mathText(o.value, 'span')))));
  }
  let timer;
  [qtype, text, ...opts].forEach((el) => el.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(sync, 200); }));
  qtype.addEventListener('change', sync);
  sync();

  const form = h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    const payload = { topic_id: Number(topic.value), qtype: qtype.value, difficulty: diff.value, text: text.value,
      opt_a: opts[0].value, opt_b: opts[1].value, opt_c: opts[2].value, opt_d: opts[3].value, answer: answer.value, solution: solution.value };
    try {
      if (q) await api('PUT', `/api/ws/${ws.id}/questions/${q.id}`, payload);
      else await api('POST', `/api/ws/${ws.id}/questions`, payload);
      if (!q) { text.value = ''; opts.forEach((o) => { o.value = ''; }); answer.value = ''; solution.value = ''; sync(); text.focus(); }
      await refreshWorkspaces();
      onSaved();
    } catch (e) { err.textContent = e.message; }
  } },
  field('Topic', topic),
  h('div', { class: 'grid2' }, field('Type', qtype), field('Difficulty', diff)),
  h('p', { class: 'hint', style: 'margin:-.3rem 0 .9rem' },
    'Auto asks Gemini to read the question and tag it easy, medium or hard. Pick a level to set it yourself.'),
  field('Question', text), optBox, answerField, field('Solution', solution), preview, err,
  h('button', { class: 'btn primary', type: 'submit' }, q ? 'Save question' : 'Add question'));
  return form;
}

async function tabAdd(ws, body) {
  const result = h('div', { class: 'stack', 'aria-live': 'polite' });
  const paste = h('textarea', { style: 'font-family:monospace;min-height:7rem', placeholder: 'Or paste CSV rows here' });
  const file = h('input', { type: 'file', accept: '.csv,text/csv', onchange: async (e) => {
    const f = e.target.files[0];
    if (f) paste.value = await f.text();
  } });
  body.append(
    h('div', { class: 'grid2', style: 'align-items:start' },
      h('div', { class: 'card' }, h('h2', { style: 'margin-bottom:1rem' }, 'Add one question'),
        questionForm(ws, null, () => toast('Question added.'))),
      h('div', { class: 'card stack' }, h('h2', {}, 'Import many from a CSV file'),
        h('p', { class: 'muted' }, 'Export your sheet from Excel as CSV. Columns: topic, type, question, option_a to option_d, answer, solution, and difficulty if you want to set it yourself. Leave difficulty empty and Gemini tags it. Topic names must match the ones in this subject.'),
        h('a', { href: '/sample_questions.csv', download: 'sample_questions.csv' }, 'Download a sample file'),
        field('CSV file', file), paste,
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          const res = await attempt(() => api('POST', `/api/ws/${ws.id}/import`, { csv: paste.value }));
          if (!res) return;
          await refreshWorkspaces();
          result.replaceChildren(h('div', { class: 'banner' }, `Added ${res.added} question${res.added === 1 ? '' : 's'}.` +
            (res.errors.length ? ` ${res.errors.length} row${res.errors.length === 1 ? '' : 's'} need attention:` : '')),
          res.errors.length ? h('ul', {}, res.errors.slice(0, 40).map((e) => h('li', {}, `Row ${e.row}: ${e.error}`))) : null);
        } }, 'Import questions'),
        result)));
}

async function tabGenerate(ws, body) {
  const stats = await api('GET', `/api/ws/${ws.id}/stats`);
  const byTopic = Object.fromEntries(stats.topics.map((t) => [t.topic_id, t.types]));
  const tplSelect = h('select', {}, state.templates.map((t) => h('option', { value: t.id }, t.name)));
  const title = h('input', { type: 'text', value: `${ws.subject} ${ws.batch} test` });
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

  const topicBox = h('div', { class: 'topics-grid' }, ws.topics.map((t) => {
    const ty = byTopic[t.id] || {};
    const has = Object.values(ty).some((x) => x.fresh + x.used > 0);
    const s = (k) => (ty[k] ? ty[k].fresh : 0);
    const cb = h('input', { type: 'checkbox', disabled: !has, onchange: () => { paintPriorities(); updateAvail(); } });
    picks.set(t.id, cb);
    return h('label', { class: 'topic-pick' + (has ? '' : ' off') }, cb, h('span', { class: 'grow' },
      h('strong', {}, t.name),
      h('div', { class: 'small muted' }, has
        ? `${s('mcq_single')} single, ${s('mcq_multi')} multiple, ${s('numerical')} numerical fresh`
        : 'no questions yet')));
  }));

  function spec() { return state.templates.find((t) => t.id === Number(tplSelect.value)).spec; }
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

  function drawSections() {
    rows = [];
    const s = spec();
    const tbody = h('tbody');
    s.sections.forEach((sec) => {
      const start = splitMix(sec.count, s.difficulty_mix);
      const nums = start.map((value, k) => h('input', { type: 'number', min: 0, max: 200, value,
        'aria-label': `${sec.name}: ${LEVEL[k + 1].toLowerCase()} questions`, oninput: updateAvail }));
      const totalCell = h('span', { class: 'diff-total' }, start.reduce((a, b) => a + b, 0));
      rows.push({ nums, totalCell });
      tbody.append(h('tr', {}, h('td', {}, h('strong', {}, sec.name)),
        h('td', { class: 'small muted' }, QTYPE[sec.qtype]),
        nums.map((n) => h('td', {}, n)), h('td', {}, totalCell),
        h('td', { class: 'small muted' }, marksLine(sec))));
    });
    rowsBox.replaceChildren(h('div', { style: 'overflow-x:auto' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Section', 'Type', 'Easy', 'Medium', 'Hard', 'Total', 'Marking'].map((x) => h('th', {}, x)))),
      tbody)), h('p', { class: 'hint' }, 'The paper takes exactly these numbers when the bank has them.'));
    updateAvail();
  }

  function readRow(i) {
    return rows[i].nums.map((n) => Math.max(0, Math.floor(Number(n.value) || 0)));
  }

  function updateAvail() {
    const chosen = selectedTopics();
    rows.forEach((row, i) => { row.totalCell.textContent = readRow(i).reduce((a, b) => a + b, 0); });
    if (!chosen.length) {
      availBox.replaceChildren(h('div', {}, 'Choose topics to see how many questions the bank can supply.'));
      return;
    }
    availBox.replaceChildren(...spec().sections.map((sec, i) => {
      const counts = readRow(i);
      const want = counts.reduce((a, b) => a + b, 0);
      const cap = chosen.reduce((s, tid) => s + total(tid, sec.qtype), 0);
      const levelCap = [1, 2, 3].map((lv) => chosen.reduce((s, tid) => s + levelTotal(tid, sec.qtype, lv), 0));
      const short = [1, 2, 3].filter((lv) => counts[lv - 1] > levelCap[lv - 1]);
      let line = `${sec.name}: ${want} wanted, ${cap} available`;
      if (want > cap) line += ' \u2014 the paper will be short';
      else if (short.length) line += ` \u2014 not enough ${short.map((lv) => LEVEL[lv].toLowerCase()).join(' or ')} questions`;
      return h('div', { class: short.length || want > cap ? 'bad' : '' }, line + '.');
    }));
  }

  tplSelect.addEventListener('change', () => { drawSections(); paintPriorities(); });
  drawSections();
  paintPriorities();

  body.append(h('form', { class: 'stack', onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    const topic_ids = selectedTopics();
    if (!topic_ids.length) { err.textContent = 'Choose at least one topic in step 1.'; return; }
    const cnt = {}, levels = {};
    spec().sections.forEach((sec, i) => {
      const nums = readRow(i);
      levels[i] = { easy: nums[0], medium: nums[1], hard: nums[2] };
      cnt[i] = nums.reduce((a, b) => a + b, 0);
    });
    if (!Object.values(cnt).some((n) => n > 0)) { err.textContent = 'Ask for at least one question in step 3.'; return; }
    const priorities = {};
    topic_ids.forEach((tid) => { priorities[tid] = prios.get(tid) || 2; });
    try {
      const r = await api('POST', `/api/ws/${ws.id}/generate`, { template_id: Number(tplSelect.value), topic_ids,
        counts: cnt, levels, priorities, title: title.value, seed: seed.value === '' ? null : Number(seed.value) });
      location.hash = '#/paper/' + r.paper_id;
    } catch (e) { err.textContent = e.message; }
  } },
  h('h2', {}, 'Make a paper'),
  h('p', { class: 'muted' }, 'Three steps: the topics, how much each topic matters, then how many easy, medium and hard questions you want.'),
  h('div', { class: 'grid2' }, field('Paper format', tplSelect, 'Formats are set up by your admin.'), field('Title', title)),
  h('section', { class: 'step' }, h('div', { class: 'step-head' },
    h('span', { class: 'step-no' }, '1'), h('h2', {}, 'Choose topics'),
    h('div', { class: 'row', style: 'margin-left:auto' },
      h('button', { class: 'btn small', type: 'button', onclick: () => { picks.forEach((cb) => { if (!cb.disabled) cb.checked = true; }); paintPriorities(); updateAvail(); } }, 'Select all'),
      h('button', { class: 'btn small', type: 'button', onclick: () => { picks.forEach((cb) => { cb.checked = false; }); paintPriorities(); updateAvail(); } }, 'Clear'))),
    topicBox),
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
async function viewPaper(id) {
  const p = await api('GET', '/api/papers/' + id);
  const isTeacher = state.user.role === 'teacher';
  const draft = p.status === 'draft' && isTeacher;
  const answersBox = h('input', { type: 'checkbox', checked: state.showAnswers, onchange: (e) => { state.showAnswers = e.target.checked; paintAnswers(); } });
  const sheet = h('div', { class: 'sheet' });
  let n = 0;
  p.sections.forEach((sec) => {
    if (!sec.items.length) return;
    sheet.append(h('div', { class: 'sec-head' }, h('h2', {}, sec.name + ' (' + QTYPE[sec.qtype] + ')'),
      h('div', { class: 'small muted' }, marksLine(sec))));
    sec.items.forEach((it) => {
      n += 1;
      const letters = new Set(it.answer.split(','));
      const ans = h('div', { class: 'answer-line ans', hidden: true }, 'Answer: ' + it.answer);
      sheet.append(h('div', { class: 'pq' }, h('div', { class: 'pq-no' }, n + '.'),
        h('div', { class: 'pq-body' },
          h('div', { class: 'q-meta' }, chip(it.topic), chip(LEVEL[it.difficulty]), it.part === 'next' ? chip('repeat: topic round restarted', 'set_aside') : null),
          mathText(it.text, 'div', 'q-text'),
          it.qtype === 'numerical' ? null : h('ul', { class: 'opts' }, it.options.map((o, i) =>
            h('li', { 'data-letter': 'ABCD'[i], 'data-correct': letters.has('ABCD'[i]) ? '1' : '' }, h('span', { class: 'opt-key' }, 'ABCD'[i] + '.'), mathText(o, 'span')))),
          ans,
          draft ? h('div', { class: 'pq-tools' }, h('button', { class: 'btn small', type: 'button', onclick: async () => {
            const r = await attempt(() => api('POST', `/api/papers/${id}/replace`, { item_id: it.item_id }));
            if (!r) return;
            toast('Replaced. The old question is set aside' + (r.topic_changed ? ', and the new one comes from another selected topic.' : '.'));
            viewPaper(id);
          } }, 'Replace this question')) : null)));
    });
  });
  function paintAnswers() {
    sheet.querySelectorAll('.ans').forEach((a) => { a.hidden = !state.showAnswers; });
    sheet.querySelectorAll('li[data-correct="1"]').forEach((li) => li.classList.toggle('correct', state.showAnswers));
  }
  const back = isTeacher ? '#/ws/' + p.workspace_id + '/papers' : '#/admin/workspaces';
  mount(shell(
    h('div', { class: 'crumbs' }, h('a', { href: back }, isTeacher ? 'Papers' : 'Admin')),
    h('div', { class: 'row spread' }, h('div', {}, h('h1', {}, p.title),
      h('p', { class: 'muted' }, `${p.subject}, ${p.batch}. ${p.sections.reduce((s, x) => s + x.items.length, 0)} questions, ${p.total_marks} marks. Draw number ${p.seed}.`)),
    chip(p.status === 'final' ? 'Final' : 'Draft', p.status)),
    p.notes.length ? h('div', { class: 'banner', style: 'margin:.8rem 0' }, p.notes.join(' ')) : null,
    draft ? h('div', { class: 'banner', style: 'margin:.8rem 0' }, 'This is a draft. Replace any question you do not like, then finalize. Questions only count as used once you finalize.') : null,
    h('div', { class: 'row', style: 'margin:1rem 0' },
      draft ? h('button', { class: 'btn primary', type: 'button', onclick: () => finalizeDialog(p) }, 'Finalize paper') : null,
      h('a', { class: 'btn', href: `/print?paper=${id}&key=0`, target: '_blank', rel: 'noopener' }, 'Print question paper'),
      h('a', { class: 'btn', href: `/print?paper=${id}&key=1`, target: '_blank', rel: 'noopener' }, 'Print with answer key'),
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
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        if (await attempt(() => api('POST', `/api/papers/${p.id}/finalize`))) { dlg.close(); toast('Paper finalized.'); await refreshWorkspaces(); viewPaper(p.id); }
      } }, 'Finalize'),
      h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Keep editing'))));
}

/* ---------- admin ---------- */
async function viewAdmin(tab) {
  const data = await api('GET', '/api/admin/overview');
  const tabs = [['workspaces', 'Workspaces'], ['people', 'People'], ['subjects', 'Subjects and topics'], ['formats', 'Paper formats']];
  const body = h('div');
  mount(shell(h('h1', {}, 'Admin'),
    h('p', { class: 'muted' }, 'You set up who teaches what. Question banks stay private to each teacher.'),
    h('nav', { class: 'tabs' }, tabs.map(([k, l]) => h('a', { href: '#/admin/' + k, 'aria-current': k === tab ? 'page' : null }, l))), body));
  ({ workspaces: adminWorkspaces, people: adminPeople, subjects: adminSubjects, formats: adminFormats }[tab] || adminWorkspaces)(data, body);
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

function adminPeople(d, body) {
  const f = { name: h('input', { type: 'text', required: true }), username: h('input', { type: 'text', required: true, autocomplete: 'off' }), password: h('input', { type: 'password', required: true, autocomplete: 'new-password' }) };
  body.append(h('div', { class: 'card' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Name', 'Username', 'Role', ''].map((x) => h('th', {}, x)))),
    h('tbody', {}, d.users.map((u) => h('tr', {}, h('td', {}, u.name), h('td', {}, u.username), h('td', {}, u.role),
      h('td', { class: 'row' },
        h('button', { class: 'btn small', type: 'button', onclick: () => {
          const pw = prompt('New password for ' + u.name + ' (at least 8 characters):');
          if (pw) adminCall(() => api('POST', `/api/admin/users/${u.id}/password`, { password: pw }), 'Password reset.');
        } }, 'Reset password'),
        h('button', { class: 'btn small danger', type: 'button', onclick: () => confirm('Delete ' + u.name + '?') && adminCall(() => api('DELETE', '/api/admin/users/' + u.id), 'Account deleted.') }, 'Delete'))))))),
  h('form', { class: 'card', style: 'margin-top:1.25rem;max-width:480px', onsubmit: (ev) => {
    ev.preventDefault();
    adminCall(() => api('POST', '/api/admin/users', { name: f.name.value, username: f.username.value, password: f.password.value, role: 'teacher' }), 'Teacher account created.');
  } }, h('h2', { style: 'margin-bottom:1rem' }, 'New teacher account'), field('Full name', f.name), field('Username', f.username),
  field('Starting password', f.password, 'At least 8 characters. The teacher can change it after signing in.'),
  h('button', { class: 'btn primary', type: 'submit' }, 'Create account')));
}

function adminSubjects(d, body) {
  const subj = h('input', { type: 'text', placeholder: 'New subject name' });
  body.append(h('div', { class: 'stack' }, d.subjects.map((s) => {
    const topics = h('textarea', { placeholder: 'Add topics, one per line' });
    return h('div', { class: 'card' }, h('h2', {}, s.name),
      h('div', { class: 'row', style: 'margin:.8rem 0' }, s.topics.length ? s.topics.map((t) => h('span', { class: 'chip' }, t.name + (t.questions ? ` (${t.questions})` : ''), ' ',
        h('button', { type: 'button', class: 'btn small', style: 'padding:0 .35rem;margin-left:.2rem', 'aria-label': 'Remove ' + t.name, disabled: t.questions > 0,
          onclick: () => adminCall(() => api('DELETE', '/api/admin/topics/' + t.id), 'Topic removed.') }, '\u00d7'))) : h('span', { class: 'muted' }, 'No topics yet.')),
      topics, h('button', { class: 'btn small', style: 'margin-top:.5rem', type: 'button', onclick: () => adminCall(() => api('POST', '/api/admin/topics', { subject_id: s.id, name: topics.value }), 'Topics added.') }, 'Add topics'));
  }), h('form', { class: 'card', onsubmit: (ev) => { ev.preventDefault(); adminCall(() => api('POST', '/api/admin/subjects', { name: subj.value }), 'Subject added.'); } },
  field('Add a subject', subj), h('button', { class: 'btn primary', type: 'submit' }, 'Add subject'))));
}

function adminFormats(d, body) {
  body.append(h('div', { class: 'row spread', style: 'margin-bottom:1rem' }, h('p', { class: 'muted', style: 'margin:0' }, 'A format describes one subject\'s part of a paper: its sections, question counts and marking.'),
    h('button', { class: 'btn primary', type: 'button', onclick: () => formatEditor(null) }, 'New format')),
  h('div', { class: 'stack' }, state.templates.map((t) => h('div', { class: 'card' }, h('div', { class: 'row spread' }, h('h2', {}, t.name),
    h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', onclick: () => formatEditor(t) }, 'Edit'),
      h('button', { class: 'btn small danger', type: 'button', onclick: () => confirm('Delete this format? Existing papers keep their layout.') && attempt(() => api('DELETE', '/api/admin/templates/' + t.id)).then(async () => { await loadMeta(); render(); }) }, 'Delete'))),
  h('ul', {}, t.spec.sections.map((s) => h('li', {}, `${s.name}: ${s.count} ${QTYPE[s.qtype].toLowerCase()}, ${marksLine(s)}.`)))))));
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
      qtype: h('select', { value: s.qtype, 'aria-label': 'Type' }, Object.entries(QTYPE).map(([k, l]) => h('option', { value: k }, l))),
      count: h('input', { type: 'number', min: 0, value: s.count }), marks: h('input', { type: 'number', min: 0, step: 'any', value: s.marks }),
      negative: h('input', { type: 'number', min: 0, step: 'any', value: s.negative }), partial: h('input', { type: 'checkbox', checked: s.partial }),
      instructions: h('input', { type: 'text', value: s.instructions || '' }),
    };
    const box = h('div', { class: 'card', style: 'padding:.8rem' }, h('div', { class: 'grid4' }, field('Section name', r.name), field('Type', r.qtype), field('Questions', r.count), field('Marks each', r.marks)),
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
  h('div', {}, h('label', {}, 'Difficulty mix (share of questions)'), h('div', { class: 'grid4' }, field('Easy %', mix[0]), field('Medium %', mix[1]), field('Hard %', mix[2]))),
  rows, h('button', { class: 'btn small', type: 'button', onclick: () => addRow({ name: 'New section', qtype: 'mcq_single', count: 5, marks: 4, negative: 1, partial: false, instructions: '' }) }, 'Add a section'),
  err, h('button', { class: 'btn primary', type: 'submit' }, 'Save format'));
  const dlg = openDialog(tpl ? 'Edit format' : 'New format', form);
  dlg.style.width = 'min(900px, 96vw)';
}

/* ---------- start ---------- */
(async function boot() {
  try {
    state.user = (await api('GET', '/api/me')).user;
    if (state.user) await loadMeta();
  } catch (e) { /* show sign-in */ }
  render();
})();
