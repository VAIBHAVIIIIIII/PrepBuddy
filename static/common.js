'use strict';
// Shared helpers for the app and the print page.

// Light or dark: the saved choice wins, otherwise the system preference. This runs before the
// screens paint, so the page never flashes the wrong theme.
const THEME_KEY = 'paperdesk-theme';
function preferredTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch (e) { /* storage blocked */ }
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function setTheme(mode) {
  document.documentElement.dataset.theme = mode;
  try { localStorage.setItem(THEME_KEY, mode); } catch (e) { /* storage blocked */ }
}
document.documentElement.dataset.theme = document.documentElement.dataset.theme || preferredTheme();

const QTYPE = { mcq_single: 'Single correct', mcq_multi: 'Multiple correct', numerical: 'Numerical', matrix: 'Matrix match' };
// What a paper section can be: a question type, or whole paragraphs with their questions.
const SECTION_TYPE = Object.assign({}, QTYPE, { comprehension: 'Paragraph questions' });
const PASSAGE_TYPES = ['mcq_single', 'mcq_multi', 'numerical']; // what a question inside a paragraph can be
const LEVEL = { 1: 'Easy', 2: 'Medium', 3: 'Hard' };
const STATUS = { fresh: 'Fresh', used: 'Used', set_aside: 'Set aside' };

async function api(method, url, body) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (method !== 'GET') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body === undefined ? {} : body);
  }
  const res = await fetch(url, opts);
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty body */ }
  if (!res.ok) {
    const err = new Error(data.error || 'Something went wrong.');
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

// Send a file as the raw request body. The custom header is what the server checks to know the
// upload came from these screens.
async function uploadFile(url, blob) {
  const res = await fetch(url, { method: 'POST', credentials: 'same-origin',
    headers: { 'X-Paper-Desk': '1', 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty body */ }
  if (!res.ok) {
    const err = new Error(data.error || 'The upload failed.');
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

// Phone photos are several MB. Shrink to 1800 px on the long side before upload: plenty to read maths,
// quick on mobile data, and well inside the free Gemini limits.
async function shrinkPhoto(file, maxSide = 1800) {
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch (e) {
    throw new Error('"' + (file.name || 'This picture') + '" could not be read. Use a JPEG or PNG photo.');
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; // JPEG has no transparency, so transparent areas must start white
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  if (bitmap.close) bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob(
    (b) => (b ? resolve(b) : reject(new Error('Could not prepare the photo.'))), 'image/jpeg', 0.85));
}

// replaceChildren / append turn a null argument into the text "null", so null and false are dropped here.
function put(el, ...nodes) { el.replaceChildren(...nodes.flat(Infinity).filter((n) => n != null && n !== false)); }

// Build DOM without innerHTML so question text can never inject markup.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false || k === 'value') continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  if (attrs && attrs.value != null) el.value = attrs.value;
  return el;
}

const MATH_DELIMS = [
  { left: '$$', right: '$$', display: true },
  { left: '\\[', right: '\\]', display: true },
  { left: '\\(', right: '\\)', display: false },
  { left: '$', right: '$', display: false },
];

function typeset(el) {
  if (!window.renderMathInElement || !el) return;
  try { window.renderMathInElement(el, { delimiters: MATH_DELIMS, throwOnError: false }); } catch (e) { /* show raw text */ }
}

// Text that may contain LaTeX between $...$
function mathText(text, tag = 'div', cls = '') {
  const el = h(tag, { class: ('math ' + cls).trim() });
  el.textContent = text;
  typeset(el);
  return el;
}

// KaTeX is loaded with defer, so it is ready by the load event: typeset everything that was waiting.
function typesetAll() { document.querySelectorAll('.math').forEach(typeset); }
window.addEventListener('load', typesetAll);

function fmtDate(ts) {
  if (!ts) return '';
  return new Date(ts * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function marksLine(sec) {
  const parts = [`+${sec.marks} for a correct answer`];
  if (sec.partial) parts.push('partial marks for partly correct answers');
  parts.push(sec.negative ? `\u2212${sec.negative} for a wrong answer` : 'no negative marking');
  return parts.join(', ');
}

/* ---------- matrix match: Column I (A, B, C...) against Column II (P, Q, R...) ---------- */
const LEFT_LABELS = 'ABCDEF';
const RIGHT_LABELS = 'PQRSTU';
const MATRIX_HINT = 'Pairs like A-P,Q;B-R;C-S;D-T. Give every Column I row at least one match.';

function splitLines(text) { return String(text || '').split('\n').map((x) => x.trim()).filter(Boolean); }

function matrixNode(left, right) {
  const rows = Math.max(left.length, right.length);
  const cell = (items, labels, i) => (i < items.length
    ? h('td', {}, h('span', { class: 'opt-key' }, '(' + labels[i] + ')'), mathText(items[i], 'span')) : h('td'));
  const body = [];
  for (let i = 0; i < rows; i += 1) body.push(h('tr', {}, cell(left, LEFT_LABELS, i), cell(right, RIGHT_LABELS, i)));
  return h('table', { class: 'matrix' }, h('thead', {}, h('tr', {}, h('th', {}, 'Column I'), h('th', {}, 'Column II'))), h('tbody', {}, body));
}

// Two boxes, one item per line. Labels are added for the teacher.
function matrixEditor(v, onInput) {
  const left = h('textarea', { 'aria-label': 'Column I', value: (v.left || []).join('\n'), placeholder: 'One item per line, 2 to 6 items' });
  const right = h('textarea', { 'aria-label': 'Column II', value: (v.right || []).join('\n'), placeholder: 'One item per line, 2 to 6 items' });
  [left, right].forEach((el) => el.addEventListener('input', () => onInput && onInput()));
  const box = (label, el) => h('div', { class: 'field' }, h('label', {}, label), el);
  return {
    el: h('div', { class: 'grid2' }, box('Column I (labelled A, B, C...)', left), box('Column II (labelled P, Q, R...)', right)),
    left: () => splitLines(left.value), right: () => splitLines(right.value),
    set: (l, r) => { left.value = (l || []).join('\n'); right.value = (r || []).join('\n'); },
    inputs: [left, right],
  };
}

// A paragraph shown above its questions, with the figure if it has one.
// figure: a figure id of the bank, or the URL of a figure (PYQ library figures have their own address)
function passageNode(text, figure) {
  const src = !figure ? null : (String(figure).startsWith('/') ? figure : '/api/figures/' + figure);
  return h('div', { class: 'passage' }, h('div', { class: 'passage-label' }, 'Paragraph'), mathText(text, 'div', 'passage-text'),
    src ? h('img', { class: 'fig', src, alt: 'Figure for the paragraph' }) : null);
}
