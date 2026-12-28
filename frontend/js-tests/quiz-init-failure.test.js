// Quiz initialization waits and failure reporting (issue #828).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const BASIC_QUIZ = path.join(__dirname, '..', 'html', 'js', 'app.basicQuiz.js');

function installFakeTimers(w) {
  let nextId = 1;
  const pending = new Map();
  const delays = [];
  w.setTimeout = function (fn, delay) {
    const id = nextId++;
    pending.set(id, { fn: fn, delay: delay });
    delays.push(delay);
    return id;
  };
  w.clearTimeout = function (id) {
    pending.delete(id);
  };
  return {
    pending: pending,
    delays: delays,
    runNext: function () {
      const entry = pending.entries().next();
      if (entry.done) { return null; }
      const id = entry.value[0];
      const timer = entry.value[1];
      pending.delete(id);
      timer.fn();
      return timer.delay;
    }
  };
}

function stubQuizGlobals(w) {
  w.gUpdateCardboxScores = function () {};
  w.appendDebugLog = function () {};
  w.console.error = function () {};
}

function flush() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

function questionResponse() {
  return {
    questions: [{
      alpha: 'AEINRT',
      answers: ['RETAIN'],
      words: { RETAIN: ['', '', '', [0, 0], ''] },
      cardbox: null,
      cardboxEligible: false,
      correct: 0,
      incorrect: 0,
      nextScheduled: null
    }],
    eof: false
  };
}

test('failed newQuiz records failure and issues no repeating wait timers', async function () {
  const { w } = createWindow();
  try {
    stubQuizGlobals(w);
    const timers = installFakeTimers(w);
    let rejectInit;
    const requests = [];
    w.fetchWithAuth = function (url) {
      requests.push(url);
      if (url === 'newQuiz') {
        return new Promise(function (resolve, reject) { rejectInit = reject; });
      }
      throw new Error('unexpected request ' + url);
    };

    const quiz = new w.Quiz(true, true, false, -1);
    // Multiple callers before newQuiz settles share one wait timer.
    quiz.loadQuestions(1);
    quiz.loadQuestions(2);
    quiz.loadQuestions(1);
    assert.strictEqual(timers.pending.size, 1);
    assert.strictEqual(timers.delays.length, 1);
    assert.strictEqual(timers.delays[0], 30);
    assert.strictEqual(quiz.loadWaitNumQ, 2);

    rejectInit(new Error('HTTP 500'));
    await flush();

    assert.strictEqual(quiz.initialized, false);
    assert.strictEqual(quiz.initFailed, true);
    assert.strictEqual(quiz.hasHTTPError, true);
    assert.match(quiz.initError.message, /HTTP 500/);
    assert.strictEqual(quiz.questionsLoaded, 0);
    assert.strictEqual(timers.pending.size, 0, 'failure clears the pending wait');

    // Further requests do not re-arm the poll.
    quiz.loadQuestions(1);
    quiz.loadQuestions(1);
    assert.strictEqual(timers.pending.size, 0);
    assert.strictEqual(timers.delays.length, 1);
    assert.deepStrictEqual(requests, ['newQuiz']);
  } finally {
    w.close();
  }
});

test('a newQuiz that never settles stops after bounded backoff', function () {
  const { w } = createWindow();
  try {
    stubQuizGlobals(w);
    const timers = installFakeTimers(w);
    w.fetchWithAuth = function (url) {
      if (url === 'newQuiz') { return new Promise(function () {}); }
      throw new Error('unexpected request ' + url);
    };

    const quiz = new w.Quiz(true, true, false, -1);
    quiz.loadQuestions(1);
    let fired = 0;
    while (timers.pending.size > 0 && fired < 1000) {
      timers.runNext();
      fired++;
    }

    assert.ok(fired > 1 && fired < 1000, 'wait terminates after bounded attempts');
    assert.strictEqual(timers.delays[0], 30);
    for (let i = 1; i < timers.delays.length; i++) {
      assert.ok(timers.delays[i] >= timers.delays[i - 1]);
      assert.ok(timers.delays[i] <= 1000);
    }
    assert.strictEqual(timers.pending.size, 0);
    assert.strictEqual(quiz.initFailed, true);
    assert.strictEqual(quiz.hasHTTPError, true);
    assert.match(quiz.initError.message, /Timed out waiting for newQuiz/);

    const delayCount = timers.delays.length;
    quiz.loadQuestions(1);
    assert.strictEqual(timers.pending.size, 0);
    assert.strictEqual(timers.delays.length, delayCount);
  } finally {
    w.close();
  }
});

test('successful newQuiz clears the wait and loads the pending request once', async function () {
  const { w } = createWindow();
  try {
    stubQuizGlobals(w);
    const timers = installFakeTimers(w);
    const requests = [];
    let resolveInit;
    w.fetchWithAuth = function (url, options) {
      requests.push({ url: url, body: JSON.parse(options.body) });
      if (url === 'newQuiz') {
        return new Promise(function (resolve) { resolveInit = resolve; });
      }
      if (url === 'getQuestions') {
        return Promise.resolve({
          ok: true,
          json: function () { return questionResponse(); }
        });
      }
      throw new Error('unexpected request ' + url);
    };

    const quiz = new w.Quiz(true, true, false, -1);
    quiz.loadQuestions(1);
    quiz.loadQuestions(1);
    quiz.loadQuestions(3);
    assert.strictEqual(timers.pending.size, 1);
    assert.strictEqual(timers.delays.length, 1);
    assert.strictEqual(quiz.loadWaitNumQ, 3);

    resolveInit({
      ok: true,
      json: function () { return { quizName: 'Test Quiz' }; }
    });
    await flush();

    assert.strictEqual(timers.pending.size, 0, 'success clears the wait timer');
    assert.strictEqual(quiz.initFailed, false);
    assert.strictEqual(quiz.initError, null);
    assert.strictEqual(quiz.hasHTTPError, false);
    assert.strictEqual(quiz.initialized, true);
    assert.strictEqual(quiz.quizName, 'Test Quiz');
    assert.strictEqual(quiz.questionsLoaded, 1);
    assert.strictEqual(quiz.questions[0].alpha, 'AEINRT');

    const getRequests = requests.filter(function (r) { return r.url === 'getQuestions'; });
    assert.strictEqual(getRequests.length, 1);
    assert.strictEqual(getRequests[0].body.numQuestions, 3);
  } finally {
    w.close();
  }
});

test('BasicQuiz surfaces a newQuiz initialization failure and stops retrying', function () {
  const { w } = createWindow();
  try {
    w.eval(fs.readFileSync(BASIC_QUIZ, 'utf8') + '\nwindow.BasicQuiz = BasicQuiz;');
    const timers = installFakeTimers(w);
    const updates = [];
    w.basicQuizUI = {
      update: function (action, data) { updates.push([action, data]); },
      childUI: { QStatus: { show: function () {} } }
    };
    const basicQuiz = Object.create(w.BasicQuiz.prototype);
    basicQuiz.quiz = {
      questions: [],
      questionsLoaded: 0,
      initialized: false,
      initFailed: true,
      hasHTTPError: true
    };
    basicQuiz.hasHTTPError = false;
    basicQuiz.initQuestion();

    assert.deepStrictEqual(updates,
      [['STA_SET_CST', 'Connection Error Fetching Next Question']]);
    assert.strictEqual(basicQuiz.hasHTTPError, true);
    assert.strictEqual(timers.pending.size, 0);
    assert.strictEqual(basicQuiz.checkNetworkError(), true);
    assert.strictEqual(updates.length, 1);

    basicQuiz.quiz = {
      questions: [],
      questionsLoaded: 0,
      initialized: true,
      initFailed: false,
      hasHTTPError: false
    };
    basicQuiz.hasHTTPError = false;
    assert.strictEqual(basicQuiz.checkNetworkError(), false);
  } finally {
    w.close();
  }
});
