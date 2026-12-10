'use strict';
(async function () {
  const root = document.getElementById('root');
  const params = new URLSearchParams(location.search);
  let paper;
  try {
    // ?exam=<id>: the admin's assembled exam paper (all subjects in order); ?paper=<id>: one subject's paper
    paper = params.get('exam')
      ? await api('GET', '/api/admin/exams/' + encodeURIComponent(params.get('exam')) + '/paper')
      : await api('GET', '/api/papers/' + encodeURIComponent(params.get('paper') || ''));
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
    const body = h('div', { class: 'body' }, mathText(it.text, 'div', 'text'),
      it.figure_url ? h('img', { class: 'fig', src: it.figure_url, alt: 'Figure for question ' + no }) : null);
    if (it.qtype === 'matrix') {
      body.append(matrixNode(it.left, it.right), h('div', { class: 'blank' }, 'Answer: ________________'));
    } else if (it.qtype !== 'numerical') {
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
        h('span', {}, paper.subject + ', ' + paper.batch + (paper.exam_date ? ', ' + paper.exam_date : '')),
        h('span', {}, 'Maximum marks: ' + paper.total_marks),
        h('span', {}, 'Time: ____________'))));
    const keyRows = [];
    let n = 0, subject = null;
    for (const sec of paper.sections) {
      if (!sec.items.length) continue;
      if (sec.subject && sec.subject !== subject) {  // an assembled exam: each subject opens with its own heading
        subject = sec.subject;
        page.append(h('h2', { class: 'subject-head' }, subject));
      }
      const box = h('section', { class: 'sec' },
        h('h2', {}, sec.name + ' (' + SECTION_TYPE[sec.qtype] + ')'),
        h('div', { class: 'rule' }, (sec.instructions ? sec.instructions + ' ' : '') + marksLine(sec) + '.'));
      let group = null, groupId = null;
      for (const it of sec.items) {
        n += 1;
        if (it.passage_id) {
          if (groupId !== it.passage_id) {  // a paragraph is printed once, above its questions, and stays together
            const ps = sec.passages[String(it.passage_id)];
            groupId = it.passage_id;
            group = h('div', { class: 'pgroup' }, passageNode(ps.text, ps.figure_url));
            box.append(group);
          }
          group.append(questionNode(it, n));
        } else {
          group = null; groupId = null;
          box.append(questionNode(it, n));
        }
        keyRows.push({ no: n, answer: it.answer, solution: it.solution, figure: it.solution_figure_url, ai: it.solution_ai });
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
            state.solutions ? h('td', {}, r.ai && r.solution ? h('em', { class: 'unverified' }, '[AI draft, unverified] ') : null,
              mathText(r.solution || ''), r.figure ? h('img', { class: 'fig', src: r.figure, alt: 'Picture in the solution to question ' + r.no }) : null) : null))))));
    }
  }
  draw();
})();
