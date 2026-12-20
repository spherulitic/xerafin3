// Frontend consumers of getQuizList key their responses by result index to
// preserve backend sort order (issue #638). These tests pin the value-based
// quizid lookups.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const JS = path.join(__dirname, '..', 'html', 'js');

function load(w, file, exportLine) {
  w.eval(fs.readFileSync(path.join(JS, file), 'utf8') + '\n' + exportLine);
}

function makeInfoTable(w) {
  const row = w.document.createElement('tr');
  for (let i = 0; i < 4; i++) {
    row.appendChild(w.document.createElement('td'));
  }
  return row;
}

test('QInfo.checkQuizList reads stats from an index-keyed response', function () {
  const { w } = createWindow();
  try {
    load(w, 'frag.qInfo.js', 'window.QInfo = QInfo;');
    const row = makeInfoTable(w);
    const info = Object.create(w.QInfo.prototype);
    info.quizContent = row;
    info.data = { quizid: 42, firstSubmit: 0 };
    info.quizList = {
      quizList: {
        '0': { quizid: 42, quizsize: 50, untried: 26, correct: 22, incorrect: 2 }
      }
    };

    info.checkQuizList();

    const cells = w.$(row).find('td');
    assert.strictEqual(cells.eq(0).html(), '24/50');
    assert.strictEqual(cells.eq(1).html(), '22');
    assert.strictEqual(cells.eq(2).html(), '2');
    assert.strictEqual(cells.eq(3).html(), '91.67%');
  } finally {
    w.close();
  }
});

test('QInfo.checkQuizList leaves cells alone when the quiz is missing', function () {
  const { w } = createWindow();
  try {
    load(w, 'frag.qInfo.js', 'window.QInfo = QInfo;');
    const errors = [];
    w.console.error = function () { errors.push(Array.from(arguments).join(' ')); };
    const row = makeInfoTable(w);
    const info = Object.create(w.QInfo.prototype);
    info.quizContent = row;
    info.data = { quizid: 42, firstSubmit: 0 };
    info.quizList = {
      quizList: {
        '0': { quizid: 99, quizsize: 50, untried: 26, correct: 22, incorrect: 2 }
      }
    };

    info.checkQuizList();

    const cells = w.$(row).find('td');
    assert.strictEqual(cells.eq(0).html(), '');
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0], /checkQuizList error/);
  } finally {
    w.close();
  }
});

test('QStatus reports progress while eof is set but questions remain', function () {
  const { w } = createWindow();
  try {
    load(w, 'frag.qStatus.js', 'window.QStatus = QStatus;');
    w.overview = {
      data: {
        currentList: {
          fetched: true,
          quizList: {
            '0': { quizid: 42, quizname: 'Daily 7s', quizsize: 50, untried: 10 }
          }
        }
      },
      checks: 0,
      checkCurrentQuizStatus: function () { this.checks++; }
    };
    const status = Object.create(w.QStatus.prototype);
    status.captionText = w.document.createElement('div');
    status.cbShift = w.document.createElement('div');

    status.updateSource({ id: 42, eof: true });

    assert.strictEqual(status.captionText.innerHTML, 'Daily 7s: Question 41 of 50');
    assert.strictEqual(w.overview.checks, 0);
  } finally {
    w.close();
  }
});

test('QStatus reports completion once the quiz is actually finished', function () {
  const { w } = createWindow();
  try {
    load(w, 'frag.qStatus.js', 'window.QStatus = QStatus;');
    w.overview = {
      data: {
        currentList: {
          fetched: true,
          quizList: {
            '0': { quizid: 42, quizname: 'Daily 7s', quizsize: 50, untried: 0 }
          }
        }
      },
      checks: 0,
      checkCurrentQuizStatus: function () { this.checks++; }
    };
    const status = Object.create(w.QStatus.prototype);
    status.captionText = w.document.createElement('div');
    status.cbShift = w.document.createElement('div');

    status.updateSource({ id: 42, eof: true });

    assert.strictEqual(status.captionText.innerHTML, 'Quiz Complete.');
    assert.strictEqual(w.overview.checks, 1);
    assert.strictEqual(status.cbShift.style.display, '');

    // Cardbox has untried === -1 and should keep its label.
    w.overview.data.currentList.quizList = {
      '-1': { quizid: -1, quizname: 'Cardbox', quizsize: -1, untried: -1 }
    };
    status.updateSource({ id: -1, eof: true });
    assert.strictEqual(status.captionText.innerHTML, 'Cardbox');
    assert.strictEqual(w.overview.checks, 1);
  } finally {
    w.close();
  }
});

test('OverviewList.injectUpdate matches entries by quizid, not by key', function () {
  const { w } = createWindow();
  try {
    load(w, 'frag.overviewList.js', 'window.OverviewList = OverviewList;');
    const rows = {
      0: { updates: [], updates2: 0, update: function (d) { this.updates.push(d); }, updateButtonStates: function () { this.updates2++; } },
      1: { updates: [], updates2: 0, update: function (d) { this.updates.push(d); }, updateButtonStates: function () { this.updates2++; } }
    };
    const list = Object.create(w.OverviewList.prototype);
    list.rows = rows;
    list.data = {
      '0': { quizid: 200, untried: 5 },
      '1': { quizid: 300, untried: 5 }
    };
    const incoming = {
      '0': { quizid: 100, untried: 1 },
      '3': { quizid: 300, untried: 0 },
      '4': { quizid: 999, untried: 9 }
    };

    list.injectUpdate(incoming);

    assert.strictEqual(rows[0].updates.length, 0);
    assert.strictEqual(rows[0].updates2, 0);
    assert.strictEqual(rows[1].updates.length, 1);
    assert.strictEqual(rows[1].updates[0], incoming['3']);
    assert.strictEqual(rows[1].updates2, 1);
    assert.strictEqual(list.data['0'].quizid, 200);
    assert.strictEqual(list.data['1'], incoming['3']);
    assert.deepStrictEqual(Object.keys(list.data).sort(), ['0', '1']);
  } finally {
    w.close();
  }
});

test('Overview activateQuizzes sends real quiz IDs selected from index keys', function () {
  const { w } = createWindow();
  try {
    load(w, 'xeraUI.js', 'window.XeraOverviewManager = XeraOverviewManager;');
    const activated = [];
    const alerts = [];
    w.gFloatingAlert = function (kind, ms, title, message) {
      alerts.push(message);
    };
    const manager = Object.create(w.XeraOverviewManager.prototype);
    manager.data = {
      writeList: {
        activateQuizzes: function (ids) { activated.push(Array.from(ids)); }
      }
    };
    const list = {
      '0': { quizid: 42, bookmarked: false },
      '1': { quizid: 777, bookmarked: false },
      '2': { quizid: 900, bookmarked: true }
    };

    manager.activateQuizzes([777, 900, 123], list);

    assert.deepStrictEqual(activated, [[777]]);
    assert.strictEqual(alerts.length, 1);
    assert.match(alerts[0], /1 quiz activated/);

    // Single numeric selections are normalised too.
    manager.activateQuizzes(42, list);
    assert.deepStrictEqual(activated, [[777], [42]]);
    assert.strictEqual(alerts.length, 2);

    // Already bookmarked quizzes are not re-activatable.
    manager.activateQuizzes(900, list);
    assert.deepStrictEqual(activated, [[777], [42]]);
  } finally {
    w.close();
  }
});

test('Overview filterActiveQuizList removes the current quiz by value', function () {
  const { w } = createWindow();
  try {
    load(w, 'xeraUI.js', 'window.XeraOverviewManager = XeraOverviewManager;');
    const manager = Object.create(w.XeraOverviewManager.prototype);
    manager.data = {
      currentQuiz: 0,
      activeList: {
        quizList: {
          '0': { quizid: 777 },
          '1': { quizid: 0 },
          '2': { quizid: 900 }
        }
      }
    };

    manager.filterActiveQuizList();

    assert.deepStrictEqual(Object.keys(manager.data.activeList.quizList), ['0', '2']);
    assert.strictEqual(manager.data.activeList.quizList['0'].quizid, 777);
    assert.strictEqual(manager.data.activeList.quizList['2'].quizid, 900);
  } finally {
    w.close();
  }
});

test('checkCurrentQuizStatus only resets when the current quiz has no untried questions', function () {
  const { w } = createWindow();
  try {
    load(w, 'xeraUI.js', 'window.XeraOverviewManager = XeraOverviewManager;');
    w.xerafin = { error: { log: { add: function () {} } } };
    const calls = [];
    const manager = Object.create(w.XeraOverviewManager.prototype);
    manager.setCurrentQuizid = function (id) { calls.push(['current', id]); };
    manager.setFetchedStatus = function () { calls.push(['fetched']); };
    manager.resetWritePoll = function (callback) { callback(); };
    manager.fetchData = function (after) { calls.push(['fetch']); if (after) { after(); } };

    manager.data = {
      currentQuiz: 42,
      currentList: { quizList: { '0': { quizid: 42, untried: 3 } } }
    };
    manager.checkCurrentQuizStatus();
    assert.deepStrictEqual(calls, []);

    manager.data.currentList.quizList = {
      '0': { quizid: 42, untried: 0 }
    };
    manager.checkCurrentQuizStatus();
    assert.deepStrictEqual(calls, [['current', -1], ['fetched'], ['fetch']]);
  } finally {
    w.close();
  }
});
