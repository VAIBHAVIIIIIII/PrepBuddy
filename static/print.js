'use strict';
(async function () {
  const root = document.getElementById('root');
  const params = new URLSearchParams(location.search);
  let paper, tpl, me;
  try {
    // ?exam=<id>: the admin's assembled exam paper (all subjects in order); ?paper=<id>: one subject's paper
    [paper, tpl, me] = await Promise.all([
      params.get('exam')
        ? api('GET', '/api/admin/exams/' + encodeURIComponent(params.get('exam')) + '/paper')
        : api('GET', '/api/papers/' + encodeURIComponent(params.get('paper') || '')),
      api('GET', '/api/print/template'),
      api('GET', '/api/me')]);
  } catch (e) {
    root.append(h('p', { style: 'padding:2rem;font-family:sans-serif' }, e.status === 401 ? 'Sign in to Paper Desk first, then open this page again.' : e.message));
    return;
  }
  document.title = paper.title;
  const keyParam = params.get('key');
  const state = {
    part: keyParam === 'only' ? 'key' : keyParam === '1' ? 'both' : 'paper',  // what to print
    solutions: false,
    layout: ['one', 'two'].includes(params.get('layout')) ? params.get('layout') : tpl.layout,
    firstPage: params.get('first') !== '0',
    ownPage: tpl.own_page,
  };
  const page = h('div', { class: 'page' });
  const isAdmin = me.user && me.user.role === 'admin';

  const select = (value, options, onchange, label) => h('label', {}, label,
    h('select', { onchange: (e) => { onchange(e.target.value); draw(); } },
      options.map(([v, text]) => h('option', { value: v, selected: v === value }, text))));
  const check = (value, label, onchange) => h('label', {},
    h('input', { type: 'checkbox', checked: value, onchange: (e) => { onchange(e.target.checked); draw(); } }), label);
  const toolbar = h('div', { class: 'toolbar' },
    h('button', { type: 'button', onclick: async () => { await document.fonts.ready; window.print(); } }, 'Print or save as PDF'),  // maths fonts first
    select(state.part, [['paper', 'Question paper'], ['both', 'Paper and answer key'], ['key', 'Answer key only']], (v) => { state.part = v; }, 'Print '),
    select(state.layout, [['one', 'One column'], ['two', 'Two columns']], (v) => { state.layout = v; }, 'Layout '),
    check(state.firstPage, 'First page', (v) => { state.firstPage = v; }),
    check(state.ownPage, 'First page on its own sheet', (v) => { state.ownPage = v; }),
    check(state.solutions, 'Solutions in the key', (v) => { state.solutions = v; }),
    isAdmin ? h('a', { class: 'tool-link', href: '/#/admin/print', target: '_blank', rel: 'noopener' }, 'Edit the first page') : null,
    h('span', { class: 'hint' }, 'In the print dialog choose "Save as PDF" as the destination.'));
  root.append(toolbar, page);

  function questionNode(it, no) {
    const body = h('div', { class: 'body' }, mathText(it.text, 'div', 'text'),
      it.figure_url ? h('img', { class: 'fig', src: it.figure_url, alt: 'Figure for question ' + no }) : null);
    if (it.qtype === 'matrix') {
      body.append(matrixNode(it.left, it.right), h('div', { class: 'blank' }, 'Answer: ________________'));
    } else if (it.qtype !== 'numerical') {
      // short options sit two to a row; long ones (or ones in a narrow column) one per row
      const long = it.options.some((o) => String(o).length > (state.layout === 'two' ? 18 : 34));
      body.append(h('ul', { class: 'opts' + (long ? ' long' : '') }, it.options.map((o, i) =>
        h('li', {}, h('span', {}, '(' + 'ABCD'[i] + ')'), mathText(o, 'span')))));
    } else {
      body.append(h('div', { class: 'blank' }, 'Answer: ________________'));
    }
    return h('div', { class: 'q' }, h('div', { class: 'no' }, no + '.'), body);
  }

  // The questions, in one or two columns. A .keep block never splits: a section's heading goes with its first
  // question, and a paragraph with its first question. A question, a matrix table and a figure never split either.
  function questionsNode(keyRows) {
    const box = h('div', { class: 'qs layout-' + state.layout });
    let n = 0, subject = null;
    for (const sec of paper.sections) {
      if (!sec.items.length) continue;
      if (sec.subject && sec.subject !== subject) {  // an assembled exam: each subject opens with its own heading
        subject = sec.subject;
        box.append(h('h2', { class: 'subject-head' }, subject));
      }
      const secNode = h('section', { class: 'sec' });
      let pending = h('div', { class: 'keep' },
        h('h2', {}, sec.name + ' (' + SECTION_TYPE[sec.qtype] + ')'),
        h('div', { class: 'rule' }, (sec.instructions ? sec.instructions + ' ' : '') + marksLine(sec) + '.'));
      secNode.append(pending);
      const place = (node, container) => { if (pending) { pending.append(node); pending = null; } else container.append(node); };
      let group = null, groupId = null;
      for (const it of sec.items) {
        n += 1;
        if (it.passage_id) {
          if (groupId !== it.passage_id) {  // a paragraph is printed once, above its questions
            const ps = sec.passages[String(it.passage_id)];
            groupId = it.passage_id;
            group = h('div', { class: 'pgroup' });
            const para = passageNode(ps.text, ps.figure_url);
            if (pending) pending.append(para);
            else { pending = h('div', { class: 'keep' }, para); group.append(pending); }
            secNode.append(group);
          }
          place(questionNode(it, n), group);
        } else {
          group = null; groupId = null;
          place(questionNode(it, n), secNode);
        }
        keyRows.push({ no: n, subject: sec.subject, answer: it.answer, solution: it.solution, figure: it.solution_figure_url, ai: it.solution_ai });
      }
      box.append(secNode);
    }
    return box;
  }

  function keyNode(keyRows, separate) {
    const head = ['Q.', 'Answer'].concat(state.solutions ? ['Solution'] : []);
    const rows = [];
    let subject = null;
    for (const r of keyRows) {
      if (r.subject && r.subject !== subject) {
        subject = r.subject;
        rows.push(h('tr', { class: 'key-subject' }, h('th', { colspan: head.length }, subject)));
      }
      rows.push(h('tr', {},
        h('td', {}, r.no), h('td', {}, r.answer),
        state.solutions ? h('td', {}, r.ai && r.solution ? h('em', { class: 'unverified' }, '[AI draft, unverified] ') : null,
          mathText(r.solution || ''), r.figure ? h('img', { class: 'fig', src: r.figure, alt: 'Picture in the solution to question ' + r.no }) : null) : null));
    }
    const date = longDate(paper.exam_date || (paper.exam && paper.exam.exam_date));
    return h('section', { class: 'key' + (separate ? ' separate' : '') },
      h('h2', {}, 'Answer key: ' + paper.title),
      h('div', { class: 'key-meta' }, [paper.batch, date, 'Maximum marks ' + paper.total_marks].filter(Boolean).join(' · ')),
      h('table', {}, h('thead', {}, h('tr', {}, head.map((t) => h('th', {}, t)))), h('tbody', {}, rows)));
  }

  function draw() {
    page.replaceChildren();
    const keyRows = [];
    const questions = questionsNode(keyRows);  // also numbers the questions for the key
    if (state.part !== 'key') {
      if (state.firstPage) page.append(firstPageNode(tpl, paper, { ownPage: state.ownPage }));
      else {
        page.append(h('header', { class: 'paper-head' },
          h('h1', {}, paper.title),
          h('div', { class: 'meta' },
            h('span', {}, paper.subject + ', ' + paper.batch + (paper.exam_date ? ', ' + paper.exam_date : '')),
            h('span', {}, 'Maximum marks: ' + paper.total_marks),
            h('span', {}, 'Time: ' + (paper.duration || (paper.exam && paper.exam.duration) || tpl.duration || '____________')))));
      }
      page.append(questions);
    }
    if (state.part !== 'paper') page.append(keyNode(keyRows, state.part === 'both'));
  }
  draw();
})();
