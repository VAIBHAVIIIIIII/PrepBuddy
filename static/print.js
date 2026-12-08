'use strict';
(async function () {
  const root = document.getElementById('root');
  const params = new URLSearchParams(location.search);
  let paper;
  try {
    paper = await api('GET', '/api/papers/' + encodeURIComponent(params.get('paper') || ''));
  } catch (e) {
    root.append(h('p', { style: 'padding:2rem;font-family:sans-serif' }, e.status === 401 ? 'Sign in to Paper Desk first, then open this page again.' : e.message));
    return;
  }
  document.title = paper.title;
  const state = { key: params.get('key') === '1', solutions: false };
  const page = h('div', { class: 'page' });

  const toolbar = h('div', { class: 'toolbar' },
    h('button', { type: 'button', onclick: () => window.print() }, 'Print or save as PDF'),
    h('label', {}, h('input', { type: 'checkbox', checked: state.key, onchange: (e) => { state.key = e.target.checked; draw(); } }), 'Answer key on a separate page'),
    h('label', {}, h('input', { type: 'checkbox', checked: state.solutions, onchange: (e) => { state.solutions = e.target.checked; draw(); } }), 'Include solutions in the key'),
    h('span', { class: 'hint' }, 'In the print dialog choose "Save as PDF" as the destination.'));
  root.append(toolbar, page);

  function questionNode(it, no) {
    const body = h('div', { class: 'body' }, mathText(it.text, 'div', 'text'));
    if (it.qtype !== 'numerical') {
      body.append(h('ul', { class: 'opts' }, it.options.map((o, i) =>
        h('li', {}, h('span', {}, '(' + 'ABCD'[i] + ')'), mathText(o, 'span')))));
    } else {
      body.append(h('div', { class: 'blank' }, 'Answer: ________________'));
    }
    return h('div', { class: 'q' }, h('div', { class: 'no' }, no + '.'), body);
  }

  function draw() {
    page.replaceChildren();
    page.append(h('header', { class: 'paper-head' },
      h('h1', {}, paper.title),
      h('div', { class: 'meta' },
        h('span', {}, paper.subject + ', ' + paper.batch),
        h('span', {}, 'Maximum marks: ' + paper.total_marks),
        h('span', {}, 'Time: ____________'))));
    const keyRows = [];
    let n = 0;
    for (const sec of paper.sections) {
      if (!sec.items.length) continue;
      const box = h('section', { class: 'sec' },
        h('h2', {}, sec.name + ' (' + QTYPE[sec.qtype] + ')'),
        h('div', { class: 'rule' }, (sec.instructions ? sec.instructions + ' ' : '') + marksLine(sec) + '.'));
      for (const it of sec.items) {
        n += 1;
        box.append(questionNode(it, n));
        keyRows.push({ no: n, answer: it.answer, solution: it.solution });
      }
      page.append(box);
    }
    if (state.key) {
      const head = ['Q.', 'Answer'].concat(state.solutions ? ['Solution'] : []);
      page.append(h('section', { class: 'key' },
        h('h2', {}, 'Answer key: ' + paper.title),
        h('table', {},
          h('thead', {}, h('tr', {}, head.map((t) => h('th', {}, t)))),
          h('tbody', {}, keyRows.map((r) => h('tr', {},
            h('td', {}, r.no), h('td', {}, r.answer),
            state.solutions ? h('td', {}, mathText(r.solution || '')) : null))))));
    }
  }
  draw();
})();
