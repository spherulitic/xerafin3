// Shared AnswerArea tab accessibility (#943).
const { test } = require('node:test');
const assert = require('node:assert');
const { createWindow, makeQuestion, makeAnswerArea } = require('./support');

function key(w, target, name) {
  target.dispatchEvent(new w.KeyboardEvent('keydown', {
    key: name, bubbles: true, cancelable: true
  }));
}

function link(w, targetId) {
  return w.document.querySelector('#invTabs a[href="#' + targetId + '"]');
}

test('shared answer area exposes accessible tabs and supports keyboard navigation',
  function () {
    const { w } = createWindow();
    try {
      const q = makeQuestion(w, 'AAIINRT', ['ANTIAIR']);
      makeAnswerArea(w, q);
      const list = w.document.getElementById('invTabs');
      const cur = link(w, 'invCurDiv');
      const solved = link(w, 'invSolvedDiv');
      const missed = link(w, 'invMissedDiv');

      assert.strictEqual(list.getAttribute('role'), 'tablist');
      assert.strictEqual(list.getAttribute('aria-label'), 'Answer review');
      [cur, solved, missed].forEach(function (tab) {
        assert.strictEqual(tab.getAttribute('role'), 'tab');
        assert.ok(tab.id);
        const target = tab.getAttribute('href').slice(1);
        assert.strictEqual(tab.getAttribute('aria-controls'), target);
        assert.strictEqual(tab.getAttribute('aria-selected'), tab === cur ? 'true' : 'false');
        assert.strictEqual(tab.getAttribute('tabindex'), tab === cur ? '0' : '-1');
        const pane = w.document.getElementById(target);
        assert.strictEqual(pane.getAttribute('role'), 'tabpanel');
        assert.strictEqual(pane.getAttribute('aria-labelledby'), tab.id);
        assert.strictEqual(pane.getAttribute('aria-hidden'), tab === cur ? 'false' : 'true');
      });

      cur.focus();
      key(w, cur, 'ArrowRight');
      assert.strictEqual(w.document.activeElement, solved);
      assert.strictEqual(solved.getAttribute('aria-selected'), 'true');
      assert.strictEqual(solved.getAttribute('tabindex'), '0');
      assert.strictEqual(cur.getAttribute('aria-selected'), 'false');
      assert.strictEqual(cur.getAttribute('tabindex'), '-1');

      key(w, solved, 'End');
      assert.strictEqual(w.document.activeElement, missed);
      assert.strictEqual(missed.getAttribute('aria-selected'), 'true');

      key(w, missed, 'ArrowRight');
      assert.strictEqual(w.document.activeElement, cur, 'arrow navigation wraps');

      key(w, cur, 'ArrowLeft');
      assert.strictEqual(w.document.activeElement, missed, 'left arrow wraps backwards');

      key(w, missed, 'Home');
      assert.strictEqual(w.document.activeElement, cur);

      solved.focus();
      key(w, solved, 'Enter');
      assert.strictEqual(solved.getAttribute('aria-selected'), 'true');
      assert.strictEqual(w.document.getElementById('invSolvedDiv').getAttribute('aria-hidden'),
                         'false');
      assert.strictEqual(w.document.getElementById('invCurDiv').getAttribute('aria-hidden'),
                         'true');
    } finally {
      w.close();
    }
  });

test('showing a solved or missed entry updates tab selection for assistive tech',
  function () {
    const { w } = createWindow();
    try {
      const q = makeQuestion(w, 'AAIINRT', ['ANTIAIR']);
      const area = makeAnswerArea(w, q);
      const cur = link(w, 'invCurDiv');
      const solved = link(w, 'invSolvedDiv');
      const missed = link(w, 'invMissedDiv');

      area.displayWord(q, ['ANTIAIR'], 'SOLVED');
      assert.strictEqual(solved.getAttribute('aria-selected'), 'true');
      assert.strictEqual(cur.getAttribute('aria-selected'), 'false');

      q.unanswered = ['ANTIAIR'];
      area.displayWord(q, ['ANTIAIR'], 'WRONG');
      assert.strictEqual(missed.getAttribute('aria-selected'), 'true');
      assert.strictEqual(solved.getAttribute('aria-selected'), 'false');
      assert.strictEqual(w.document.getElementById('invMissedDiv').getAttribute('aria-hidden'),
                         'false');
    } finally {
      w.close();
    }
  });
