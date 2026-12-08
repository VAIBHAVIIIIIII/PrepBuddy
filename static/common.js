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

const QTYPE = { mcq_single: 'Single correct', mcq_multi: 'Multiple correct', numerical: 'Numerical' };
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
    throw err;
  }
  return data;
}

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
