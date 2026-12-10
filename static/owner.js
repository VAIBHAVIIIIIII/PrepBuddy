'use strict';
// The platform owner's screens: institutes, licences and usage. Nothing here can reach questions or papers.
const app = document.getElementById('app');
const ostate = { owner: null, exams: [], access: [], institutes: [], today: '' };
const STATE_LABEL = { active: 'Active', read_only: 'Read-only', locked: 'Locked' };
const STATE_CLASS = { active: 'fresh', read_only: 'set_aside', locked: 'warn' };

function toast(message, bad) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, message);
  document.body.append(t);
  setTimeout(() => t.remove(), bad ? 6500 : 3500);
}
function field(label, input, hint) {
  return h('div', { class: 'field' }, h('label', {}, label), input, hint ? h('div', { class: 'hint' }, hint) : null);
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
function shell(...content) {
  return [
    h('div', { class: 'top' }, h('div', { class: 'top-in' },
      h('span', { class: 'brand' }, 'Paper Desk'), h('span', { class: 'inst' }, 'Platform owner'),
      ostate.owner ? h('span', { class: 'who' }, ostate.owner.name) : null,
      ostate.owner ? h('button', { type: 'button', onclick: passwordDialog }, 'Change password') : null,
      ostate.owner ? h('button', { type: 'button', onclick: logout }, 'Sign out') : null)),
    h('main', {}, content),
  ];
}
function mount(...nodes) { app.replaceChildren(...nodes.flat()); }

async function logout() {
  try { await api('POST', '/api/owner/logout'); } catch (e) { /* signed out anyway */ }
  ostate.owner = null;
  render();
}

function passwordDialog() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const nw = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div', { class: 'error', role: 'alert' });
  const dlg = openDialog('Change password', h('form', { onsubmit: async (ev) => {
    ev.preventDefault();
    try { await api('POST', '/api/owner/password', { current: cur.value, new: nw.value }); dlg.close(); toast('Password changed.'); } catch (e) { err.textContent = e.message; }
  } }, field('Current password', cur), field('New password', nw, 'At least 10 characters.'), err,
  h('button', { class: 'btn primary', type: 'submit' }, 'Change password')));
}

function viewLogin() {
  const user = h('input', { type: 'text', autocomplete: 'username', required: true, autocapitalize: 'none' });
  const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const err = h('div', { class: 'error', role: 'alert' });
  mount(shell(h('form', { class: 'card login', onsubmit: async (ev) => {
    ev.preventDefault();
    try {
      ostate.owner = (await api('POST', '/api/owner/login', { username: user.value, password: pass.value })).owner;
      render();
    } catch (e) { err.textContent = e.message; }
  } }, h('h1', {}, 'Owner sign in'), h('p', { class: 'muted' }, 'Institutes, licences and usage.'),
  field('Username', user), field('Password', pass), err, h('button', { class: 'btn primary', type: 'submit' }, 'Sign in'))));
  user.focus();
}

// The package decides the exams: JEE, MHT CET and NEET have fixed exams, Full access ticks its own.
function packagePicker(access, selected) {
  const exams = examBoxes(selected);
  const pick = h('select', {}, ostate.access.map((a) => h('option', { value: a.code }, a.name)));
  pick.value = access || 'full';
  const note = h('p', { class: 'hint' });
  const sync = () => {
    const a = ostate.access.find((x) => x.code === pick.value) || {};
    note.textContent = a.note || '';
    exams.lock(a.exams);
  };
  pick.addEventListener('change', sync);
  sync();
  return { pick, note, exams, value: () => pick.value };
}

function examBoxes(selected) {
  const boxes = ostate.exams.map((e) => {
    const box = h('input', { type: 'checkbox', value: e.code });
    box.checked = selected.includes(e.code);
    return { code: e.code, box, el: h('label', { class: 'row', style: 'gap:.35rem' }, box, e.name) };
  });
  const full = h('button', { class: 'btn small', type: 'button', onclick: () => boxes.forEach((b) => { b.box.checked = true; }) }, 'Full package');
  return {
    el: h('div', { class: 'row' }, boxes.map((b) => b.el), full),
    value: () => boxes.filter((b) => b.box.checked).map((b) => b.code),
    // a fixed package ticks its exams and locks the boxes; null unlocks them
    lock: (fixed) => {
      boxes.forEach((b) => { if (fixed) b.box.checked = fixed.includes(b.code); b.box.disabled = !!fixed; });
      full.disabled = !!fixed;
    },
  };
}

function plusYear(iso) {
  const d = iso ? new Date(iso + 'T00:00:00') : new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

function addDialog() {
  const name = h('input', { type: 'text', required: true });
  const slug = h('input', { type: 'text', required: true, pattern: '[a-z0-9][a-z0-9-]{0,30}[a-z0-9]', autocapitalize: 'none' });
  name.addEventListener('input', () => { if (!slug.dataset.touched) slug.value = name.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32); });
  slug.addEventListener('input', () => { slug.dataset.touched = '1'; });
  const contact = h('input', { type: 'text', placeholder: 'Phone or email of the person who pays' });
  const until = h('input', { type: 'date', required: true, value: plusYear(ostate.today) });
  const plan = h('input', { type: 'text', value: 'yearly' });
  const pkg = packagePicker('full', ostate.exams.map((e) => e.code));
  const exams = pkg.exams;
  const adminUser = h('input', { type: 'text', value: 'admin', autocapitalize: 'none' });
  const adminPass = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Leave empty to generate one' });
  const err = h('div', { class: 'error', role: 'alert' });
  const dlg = openDialog('New institute', h('form', { onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    try {
      const res = await api('POST', '/api/owner/institutes', { name: name.value, slug: slug.value, contact: contact.value,
        valid_until: until.value, plan: plan.value, access: pkg.value(), exams: exams.value(), admin_username: adminUser.value, admin_password: adminPass.value });
      dlg.close();
      await load();
      openDialog('Institute created', h('div', {},
        h('p', {}, 'Give these to the institute admin. The password is shown only now.'),
        h('table', {}, h('tbody', {},
          h('tr', {}, h('th', {}, 'Institute code'), h('td', {}, h('code', {}, res.slug))),
          h('tr', {}, h('th', {}, 'Username'), h('td', {}, h('code', {}, res.admin_username))),
          h('tr', {}, h('th', {}, 'Password'), h('td', {}, h('code', {}, res.admin_password || '(the one you typed)')))))));
    } catch (e) { err.textContent = e.message; }
  } },
  h('div', { class: 'grid2' }, field('Institute name', name), field('Institute code', slug, 'Lower-case letters, digits and dashes. Also its subdomain.')),
  h('div', { class: 'grid2' }, field('Valid until (last paid day)', until), field('Billing', plan, 'For example yearly.')),
  field('Package', pkg.pick), pkg.note, field('Exams', exams.el), field('Contact', contact),
  h('div', { class: 'grid2' }, field('First admin username', adminUser), field('First admin password', adminPass)),
  err, h('button', { class: 'btn primary', type: 'submit' }, 'Create institute')));
  name.focus();
}

function licenceDialog(inst) {
  const st = inst.settings;
  const name = h('input', { type: 'text', value: inst.name });
  const until = h('input', { type: 'date', value: st.valid_until });
  const plan = h('input', { type: 'text', value: st.plan });
  const status = h('select', {}, h('option', { value: 'active' }, 'Active'), h('option', { value: 'suspended' }, 'Suspended (locks now)'));
  status.value = st.status;
  const num = (v) => h('input', { type: 'number', min: 0, max: 3650, value: String(v) });
  const grace = num(st.grace_full_days); const ro = num(st.read_only_days); const keep = num(st.retention_days);
  const pkg = packagePicker(inst.licence.access, inst.licence.exams);
  const exams = pkg.exams;
  const err = h('div', { class: 'error', role: 'alert' });
  const history = h('div', { class: 'small muted' }, 'Loading history...');
  const dlg = openDialog(inst.name, h('div', {},
    h('div', { class: 'row', style: 'margin-bottom:1rem' },
      h('button', { class: 'btn', type: 'button', onclick: () => extend(365) }, 'Extend 1 year'),
      h('button', { class: 'btn', type: 'button', onclick: () => extend(30) }, 'Extend 30 days')),
    h('form', { onsubmit: async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      try {
        await api('PUT', `/api/owner/institutes/${inst.slug}/licence`, { name: name.value, valid_until: until.value, plan: plan.value,
          status: status.value, grace_full_days: grace.value, read_only_days: ro.value, retention_days: keep.value, access: pkg.value(), exams: exams.value() });
        dlg.close(); toast('Licence saved.'); load();
      } catch (e) { err.textContent = e.message; }
    } },
    h('div', { class: 'grid2' }, field('Name', name), field('Billing', plan)),
    h('div', { class: 'grid2' }, field('Valid until (last paid day)', until), field('Status', status)),
    field('Package', pkg.pick), pkg.note, field('Exams', exams.el),
    h('div', { class: 'grid2' }, field('Full-access grace days after expiry', grace, 'Default 0.'),
      field('Read-only days after that', ro, 'Default 7.')),
    field('Keep data for (days after read-only ends)', keep, 'Default 90. Nothing is deleted automatically yet.'),
    err, h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit' }, 'Save licence'),
      h('button', { class: 'btn', type: 'button', onclick: () => resetAdmin(inst) }, 'Reset an admin password'))),
    h('h3', { style: 'margin-top:1.2rem' }, 'History'), history));
  async function extend(days) {
    try {
      const res = await api('POST', `/api/owner/institutes/${inst.slug}/extend`, { days });
      dlg.close(); toast(`Valid until ${res.valid_until}.`); load();
    } catch (e) { err.textContent = e.message; }
  }
  api('GET', `/api/owner/institutes/${inst.slug}/history`).then((res) => {
    put(history, res.history.length ? h('ul', {}, res.history.map((x) =>
      h('li', {}, `${new Date(x.at * 1000).toLocaleString()}: ${x.action} by ${x.actor} ${JSON.stringify(x.detail)}`))) : 'No changes yet.');
  }).catch(() => put(history, ''));
}

function resetAdmin(inst) {
  const user = h('input', { type: 'text', value: 'admin', autocapitalize: 'none' });
  const pass = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Leave empty to generate one' });
  const err = h('div', { class: 'error', role: 'alert' });
  const out = h('div');
  openDialog('Reset an admin password: ' + inst.name, h('form', { onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    try {
      const res = await api('POST', `/api/owner/institutes/${inst.slug}/admin-password`, { username: user.value, password: pass.value });
      put(out, h('p', { class: 'banner' }, res.password ? `New password for ${res.username}: ${res.password} (shown only now)` : 'Password changed.'));
    } catch (e) { err.textContent = e.message; }
  } }, h('p', { class: 'muted small' }, 'Only institute admin accounts can be reset here. It signs that admin out everywhere.'),
  field('Admin username', user), field('New password', pass), err, out,
  h('button', { class: 'btn primary', type: 'submit' }, 'Reset password')));
}

async function load() {
  const [res, lib, backup] = await Promise.all([api('GET', '/api/owner/institutes'), api('GET', '/api/owner/library'),
    api('GET', '/api/owner/backup').catch(() => null)]);
  ostate.backup = backup;
  ostate.institutes = res.institutes;
  ostate.today = res.today;
  ostate.library = lib;
  viewList();
}

// The last nightly backup, so a failed or missing one is noticed (tools/backup.py writes the status).
function backupNote(b) {
  if (!b) return null;
  if (!b.last) return h('div', { class: 'banner warn', role: 'status' }, 'No backup has run yet. Set up the nightly backup (docs/DEPLOY.md).');
  const l = b.last;
  const when = new Date((l.finished_at || l.started_at) * 1000).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  const hours = (Date.now() / 1000 - (l.finished_at || l.started_at)) / 3600;
  if (!l.ok) return h('div', { class: 'banner warn', role: 'alert' }, `The last backup (${when}) failed: ${l.error || 'unknown error'}`);
  if (hours > 36) return h('div', { class: 'banner warn', role: 'alert' }, `The last backup was ${when}, more than a day ago. Check the backup timer.`);
  return h('p', { class: 'small muted' }, `Last backup ${when}: ${l.institutes} institutes, ${(l.size / 1048576).toFixed(1)} MB, `
    + (l.copied ? 'copied off the machine.' : 'NOT copied off the machine (set PAPER_DESK_BACKUP_COPY).') + ` ${b.archives} archives kept here.`);
}

function viewList() {
  const list = ostate.institutes;
  const count = (k) => list.filter((i) => i.licence.state === k).length;
  const usage = (i, k) => (i.usage && i.usage[k]) || 0;
  mount(shell(
    h('div', { class: 'row spread' }, h('h1', {}, 'Institutes'),
      h('button', { class: 'btn primary', type: 'button', onclick: addDialog }, 'New institute')),
    backupNote(ostate.backup),
    h('p', { class: 'muted' }, `${list.length} institutes: ${count('active')} active, ${count('read_only')} read-only, ${count('locked')} locked. `
      + `Today (IST) is ${ostate.today}. Usage is the last 30 days.`),
    list.length ? h('div', { class: 'card table-wrap', style: 'margin-top:1rem' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Institute', 'Code', 'Package', 'Valid until', 'State', 'Sign-ins', 'Questions added', 'Papers made', 'Papers final', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, list.map((i) => h('tr', {},
        h('td', {}, h('strong', {}, i.name), i.contact ? h('div', { class: 'small muted' }, i.contact) : null),
        h('td', {}, h('code', {}, i.slug)),
        h('td', { class: 'small' }, i.licence.access_name, h('div', { class: 'muted' }, i.licence.exams.join(', '))),
        h('td', {}, i.licence.valid_until, h('div', { class: 'small muted' }, i.licence.days_left >= 0 ? `${i.licence.days_left} days left` : `ended ${-i.licence.days_left} days ago`)),
        h('td', {}, h('span', { class: 'chip ' + STATE_CLASS[i.licence.state] }, STATE_LABEL[i.licence.state]),
          i.licence.renewal_banner && i.licence.state === 'active' ? h('div', { class: 'small muted' }, 'Renewal due') : null,
          i.licence.state === 'locked' ? h('div', { class: 'small muted' }, 'Keep data until ' + i.licence.delete_after) : null),
        h('td', {}, usage(i, 'logins')), h('td', {}, usage(i, 'questions_added')),
        h('td', {}, usage(i, 'papers_generated')), h('td', {}, usage(i, 'papers_finalized')),
        h('td', {}, h('button', { class: 'btn small', type: 'button', onclick: () => licenceDialog(i) }, 'Licence'))))))) :
      h('div', { class: 'card' }, h('p', {}, 'No institutes yet. Create the first one.')),
    libraryCard(ostate.library)));
}

// What the shared PYQ library holds (counts only). It is loaded with tools/library_load.py on the server.
function libraryCard(lib) {
  if (!lib || !lib.exists) {
    return h('div', { class: 'card', style: 'margin-top:1.5rem' }, h('h2', {}, 'PYQ library'),
      h('p', { class: 'muted' }, 'Empty. Load past-year questions on the server with tools/library_load.py.'));
  }
  const exams = ostate.exams.map((e) => e.code || e);
  return h('div', { class: 'card table-wrap', style: 'margin-top:1.5rem' }, h('h2', {}, 'PYQ library'),
    h('p', { class: 'muted' }, `${lib.questions} questions (${lib.paragraphs} paragraphs)` +
      (lib.loaded_at ? `, last loaded ${new Date(lib.loaded_at * 1000).toLocaleDateString()}` : '') +
      '. Institutes see the questions of their exams; a question can count for several exams.'),
    h('table', {}, h('thead', {}, h('tr', {}, ['Subject'].concat(exams).map((t) => h('th', {}, t)))),
      h('tbody', {}, Object.entries(lib.by_subject).map(([subj, row]) => h('tr', {}, h('td', {}, subj),
        exams.map((e) => h('td', {}, row[e] || 0)))))));
}

async function render() {
  if (!ostate.owner) return viewLogin();
  try { await load(); } catch (e) {
    if (e.status === 401) { ostate.owner = null; return viewLogin(); }
    mount(shell(h('div', { class: 'card' }, h('p', {}, e.message))));
  }
}

(async function boot() {
  try {
    const me = await api('GET', '/api/owner/me');
    ostate.owner = me.owner;
    ostate.exams = me.exams;
    ostate.access = me.access || [];
  } catch (e) { /* show sign-in */ }
  render();
})();
