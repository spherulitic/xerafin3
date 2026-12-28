// Overview quiz action buttons must have unique DOM ids (issue #832).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const OVERVIEW_ROW = path.join(__dirname, '..', 'html', 'js', 'frag.overviewRow.js');

test('overview row cardbox actions have unique button ids', function () {
  const { w } = createWindow();
  try {
    w.eval(fs.readFileSync(OVERVIEW_ROW, 'utf8') +
           '\nwindow.OverviewRow = OverviewRow;');
    const row = new w.OverviewRow({
      id: 42,
      pare: 'ov',
      data: {
        quizid: 42,
        quizname: 'Daily 7s',
        quizsize: 10,
        untried: 3,
        correct: 4,
        incorrect: 2
      },
      hasDiscard: true,
      hasCActions: true
    });
    const el = row.output();

    assert.ok(el.querySelector('#ov_rDiscard_42'));
    assert.ok(el.querySelector('#ov_rAddAll_42'));
    assert.ok(el.querySelector('#ov_rAddWrong_42'));

    const ids = Array.from(el.querySelectorAll('button')).map(function (b) {
      return b.id;
    });
    assert.strictEqual(new Set(ids).size, ids.length);
  } finally {
    w.close();
  }
});
