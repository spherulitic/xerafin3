// Cardbox credit for completed concrete alphagrams on blank questions (#831).
const { test } = require('node:test');
const assert = require('node:assert');
const { createWindow } = require('./support');

function questionResponse(alpha, answers, extra) {
  const words = {};
  answers.forEach(function (word) {
    words[word] = ['', '', '', [0, 0], ''];
  });
  return Object.assign({
    alpha: alpha,
    answers: answers.slice(),
    words: words,
    cardbox: null,
    cardboxEligible: false,
    correct: 0,
    incorrect: 0,
    nextScheduled: null
  }, extra || {});
}

function installGlobals(w) {
  w.eval('var localStorage = { qQCounter: 0, qQCorrect: 0, qQAlpha: 0 };' +
         'function appendDebugLog(){}');
  w.gCheckMilestones = function () {};
  w.gUpdateCardboxScores = function () {};
  w.overview = {
    data: { activeList: true },
    summaryFetches: 0,
    overviewUpdates: 0,
    fetchCardboxSummary: function () { this.summaryFetches++; },
    updateOverview: function () { this.overviewUpdates++; }
  };
}

function captureFetch(w, response, calls) {
  w.fetchWithAuth = function (url, options) {
    calls.push({ url: url, body: JSON.parse(options.body) });
    return Promise.resolve({
      ok: true,
      json: function () {
        return Promise.resolve(Object.assign({
          qAnswered: 1,
          startScore: 0,
          score: 0,
          cardboxUpdated: false,
          aux: { alpha: '?', aux: {} }
        }, response || {}));
      }
    });
  };
}

function tick() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

test('a concrete group completes only after all its words are typed', function () {
  const { w } = createWindow();
  try {
    installGlobals(w);
    const q = new w.Question(
      questionResponse('EIKNPR?', ['PERJINK', 'PREJINK']), true, 42);
    q.submitQuestion = function (correct) { this.autoSubmitted = correct; };

    assert.strictEqual(q.submitAnswer('PERJINK'), 1);
    assert.deepStrictEqual(Array.from(q.completedAlphas), []);

    assert.strictEqual(q.submitAnswer('PREJINK'), 1);
    assert.deepStrictEqual(Array.from(q.completedAlphas), ['EIJKNPR']);
    assert.strictEqual(q.autoSubmitted, true);
  } finally {
    w.close();
  }
});

test('separate substitution groups complete independently', function () {
  const { w } = createWindow();
  try {
    installGlobals(w);
    const q = new w.Question(
      questionResponse('AAIINR?', ['ANTIAIR', 'DIARIAN']), true, 42);
    q.submitQuestion = function () {};

    q.submitAnswer('DIARIAN');
    assert.deepStrictEqual(Array.from(q.completedAlphas), ['AADIINR']);

    q.submitAnswer('ANTIAIR');
    assert.deepStrictEqual(Array.from(q.completedAlphas), ['AADIINR', 'AAIINRT']);
  } finally {
    w.close();
  }
});

test('a correct blank submit sends its completed concrete alphagrams', async function () {
  const { w } = createWindow();
  try {
    installGlobals(w);
    const calls = [];
    captureFetch(w, {}, calls);
    const q = new w.Question(
      questionResponse('EIKNPR?', ['PERJINK', 'PREJINK']), true, 42);

    q.submitAnswer('PERJINK');
    q.submitAnswer('PREJINK');
    await tick();

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].url, 'submitQuestion');
    assert.strictEqual(calls[0].body.question, 'EIKNPR?');
    assert.strictEqual(calls[0].body.correct, true);
    assert.deepStrictEqual(calls[0].body.completedAlphas, ['EIJKNPR']);
  } finally {
    w.close();
  }
});

test('a wrong blank submit never sends completedAlphas', async function () {
  const { w } = createWindow();
  try {
    installGlobals(w);
    const calls = [];
    captureFetch(w, {}, calls);
    const q = new w.Question(
      questionResponse('EIKNPR?', ['PERJINK', 'PREJINK']), true, 42);
    q.completedAlphas = ['EIJKNPR'];

    q.markWrong();
    await tick();

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].body.correct, false);
    assert.strictEqual('completedAlphas' in calls[0].body, false);
  } finally {
    w.close();
  }
});

test('mark-correct credits only groups whose words were actually typed', async function () {
  const { w } = createWindow();
  try {
    installGlobals(w);
    const calls = [];
    captureFetch(w, {}, calls);
    const q = new w.Question(
      questionResponse('AAIINR?', ['ANTIAIR', 'DIARIAN']), true, 42);

    q.submitAnswer('ANTIAIR');       // completes AAIINRT only
    // Basic Quiz markCorrect clears unanswered before calling markCorrect().
    q.unanswered = [];
    q.wrongGuess = false;
    q.markCorrect();
    await tick();

    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0].body.completedAlphas, ['AAIINRT']);
  } finally {
    w.close();
  }
});

test('mark-correct with no typed answers sends no completedAlphas', async function () {
  const { w } = createWindow();
  try {
    installGlobals(w);
    const calls = [];
    captureFetch(w, {}, calls);
    const q = new w.Question(
      questionResponse('AAIINR?', ['ANTIAIR', 'DIARIAN']), true, 42);

    q.unanswered = [];
    q.markCorrect();
    await tick();

    assert.strictEqual(calls.length, 1);
    assert.strictEqual('completedAlphas' in calls[0].body, false);
  } finally {
    w.close();
  }
});

test('ephemeral blank drill refreshes cardbox summary when a card moved', async function () {
  const { w } = createWindow();
  try {
    installGlobals(w);
    const calls = [];
    captureFetch(w, { cardboxUpdated: true }, calls);
    const q = new w.Question(
      questionResponse('EIKNPR?', ['PERJINK', 'PREJINK'],
                       { quizid: -1, ephemeral: true }), true, -1);

    q.submitQuestion(true);
    await tick();

    assert.strictEqual(w.overview.summaryFetches, 1);
    assert.strictEqual(w.overview.overviewUpdates, 0);
  } finally {
    w.close();
  }
});

test('ephemeral blank drill leaves overview alone when no card moved', async function () {
  const { w } = createWindow();
  try {
    installGlobals(w);
    const calls = [];
    captureFetch(w, { cardboxUpdated: false }, calls);
    const q = new w.Question(
      questionResponse('EIKNPR?', ['PERJINK', 'PREJINK'],
                       { quizid: -1, ephemeral: true }), true, -1);

    q.submitQuestion(true);
    await tick();

    assert.strictEqual(w.overview.summaryFetches, 0);
    assert.strictEqual(w.overview.overviewUpdates, 0);
  } finally {
    w.close();
  }
});
