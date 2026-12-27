// Sloth submits through the server-decided cardbox contract (#712).
const { test } = require('node:test');
const assert = require('node:assert');
const { createWindow } = require('./support');

function makeSlothWindow(response) {
  const { w } = createWindow();
  const calls = [];
  w.gUpdateCardboxScores = function () {};
  w.gCheckMilestones = function () {};
  w.fetchWithAuth = function (url, options) {
    calls.push({ url: url, body: JSON.parse(options.body) });
    return Promise.resolve({
      ok: true,
      json: function () {
        return Promise.resolve(response || { score: 10, qAnswered: 1 });
      }
    });
  };
  return { w, calls };
}

function tick() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

test('Sloth submits servedCardbox and cardboxEligible for a due card', async function () {
  const { w, calls } = makeSlothWindow();
  try {
    const q = new w.SlothQuestion({
      alpha: 'ANT', words: ['ANT', 'TAN'],
      auxInfo: { cardbox: 2, difficulty: 0 }
    });
    q.isComplete = true;

    await q.submitQuestion(true);

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].url, 'submitQuestion');
    const body = calls[0].body;
    assert.deepStrictEqual(JSON.parse(JSON.stringify(body)), {
      question: 'ANT',
      correct: true,
      quizid: -1,
      servedCardbox: 2,
      cardboxEligible: true,
      incrementQ: true
    });
    assert.strictEqual('cardbox' in body, false);
  } finally { w.close(); }
});

test('partial not-due Sloth question is sent wrong with a served card', async function () {
  const { w, calls } = makeSlothWindow();
  try {
    const q = new w.SlothQuestion({
      alpha: 'ANT', words: ['ANT', 'TAN'],
      auxInfo: { cardbox: 2, difficulty: 4 }
    });
    q.unanswered.delete('ANT');

    await q.submitQuestion(true);

    const body = calls[0].body;
    assert.strictEqual(body.correct, false);
    assert.strictEqual(body.quizid, -1);
    assert.strictEqual(body.servedCardbox, 2);
    assert.strictEqual(body.cardboxEligible, false);
    assert.strictEqual(body.incrementQ, true);
    assert.strictEqual('cardbox' in body, false);
  } finally { w.close(); }
});

test('not-in-cardbox Sloth question sends a null served card', async function () {
  const { w, calls } = makeSlothWindow();
  try {
    const q = new w.SlothQuestion({
      alpha: 'ANT', words: ['ANT', 'TAN'], auxInfo: {}
    });
    q.unanswered.delete('ANT');

    await q.submitQuestion(false);

    const body = calls[0].body;
    assert.strictEqual(body.correct, false);
    assert.strictEqual(body.servedCardbox, null);
    assert.strictEqual(body.cardboxEligible, false);
    assert.strictEqual(body.incrementQ, false);
    assert.strictEqual('cardbox' in body, false);
  } finally { w.close(); }
});

test('untried Sloth questions are not submitted at all', async function () {
  const { w, calls } = makeSlothWindow();
  try {
    const quiz = new w.SlothQuiz([
      { alpha: 'ANT', words: ['ANT', 'TAN'],
        auxInfo: { cardbox: 2, difficulty: 0 } },
      { alpha: 'AB', words: ['AB', 'BA'],
        auxInfo: { cardbox: 1, difficulty: 4 } }
    ], 'ANT');
    Object.values(quiz.questions)[0].unanswered.clear();

    await quiz.end();
    await tick();

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].body.question, 'ANT');
  } finally { w.close(); }
});
