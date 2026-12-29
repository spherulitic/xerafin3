// Alphashark study-mode adapter (#939): prefetch/locking, exactly-once
// submissions, shared AnswerArea updates, failures, and exhaustion.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const JS = path.join(__dirname, '..', 'html', 'js');

function load(w, file, exportLine) {
  w.eval(fs.readFileSync(path.join(JS, file), 'utf8') + '\n' + (exportLine || ''));
}

function questionPayload(alpha, answers, extra) {
  const words = {};
  answers.forEach(function (word) {
    words[word] = ['', '', 'definition for ' + word, [0, 0], ''];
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

function okResponse(data) {
  return {
    ok: true,
    status: 200,
    json: function () { return Promise.resolve(data); }
  };
}

function settle() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

async function drain() {
  for (let i = 0; i < 5; i++) { await settle(); }
}

function makeAnswerArea(w) {
  const area = new w.AnswerArea({});
  const parent = w.document.createElement('div');
  parent.id = 'adapterAreaParent';
  w.document.body.appendChild(parent);
  w.adapterAreaParent = parent;
  w.eval('var adapterAreaParent = window.adapterAreaParent;');
  area.addDOM('adapterAreaParent');
  return area;
}

function makeHarness(w, options) {
  options = options || {};
  load(w, 'alphasharkEngine.js', 'window.AlphasharkEngine = AlphasharkEngine;');
  load(w, 'alphasharkAdapter.js',
       'window.AlphasharkStudyAdapter = AlphasharkStudyAdapter;' +
       'window.ALPHASHARK_BLANK_UNSUPPORTED_MESSAGE = ALPHASHARK_BLANK_UNSUPPORTED_MESSAGE;');

  w.localStorage.clear();
  w.localStorage.qQCounter = 0;
  w.localStorage.qQCorrect = 0;
  w.localStorage.qQAlpha = 0;
  w.overview = {
    data: { activeList: null },
    fetches: 0,
    fetchData: function () { this.fetches++; },
    fetchCardboxSummary: function () {},
    updateOverview: function () {}
  };
  w.gUpdateCardboxScores = function () {};
  w.gCheckMilestones = function () {};
  w.appendDebugLog = function () {};

  const server = {
    questions: (options.questions || []).slice(),
    isCardbox: !!options.isCardbox,
    releaseCalls: [],
    getCalls: [],
    submitCalls: [],
    newQuizCalls: [],
    failGet: options.failGet || 0,
    failSubmit: options.failSubmit || 0,
    pendingGet: null
  };

  async function fetchImpl(url, fetchOptions) {
    const body = (fetchOptions && fetchOptions.body)
      ? JSON.parse(fetchOptions.body) : {};
    if (url === 'newQuiz') {
      server.newQuizCalls.push(body);
      return okResponse({ quizName: 'Adapter Quiz', score: 0 });
    }
    if (url === 'getQuestions') {
      if (Array.isArray(body.releaseAlphas)) {
        server.releaseCalls.push(body);
        return okResponse({ questions: [], eof: false });
      }
      server.getCalls.push(body);
      if (server.pendingGet) {
        const pending = server.pendingGet;
        server.pendingGet = null;
        return pending;
      }
      if (server.failGet > 0) {
        server.failGet--;
        throw new Error('offline');
      }
      const wanted = body.numQuestions || 0;
      const questions = server.questions.splice(0, wanted);
      const eof = server.isCardbox ? false : (questions.length < wanted);
      return okResponse({ questions: questions, eof: eof });
    }
    if (url === 'submitQuestion') {
      server.submitCalls.push(body);
      if (server.failSubmit > 0) {
        server.failSubmit--;
        return Promise.reject(new Error('HTTP 500'));
      }
      return okResponse({
        qAnswered: 1, startScore: 0, score: 0, cardboxUpdated: false,
        aux: { alpha: body.question, aux: {} }
      });
    }
    throw new Error('unexpected request ' + url);
  }

  w.fetchWithAuth = fetchImpl;

  const answerArea = makeAnswerArea(w);
  const engine = new w.AlphasharkEngine(options.engineOptions || {});
  engine.start();

  const events = { errors: [], exhausted: 0 };
  const adapterOptions = Object.assign({
    quizid: options.isCardbox ? -1 : 42,
    quizname: 'Adapter Quiz',
    engine: engine,
    answerArea: answerArea,
    prefetchSize: options.prefetchSize || 2,
    fetch: fetchImpl,
    onError: function (error) { events.errors.push(error); },
    onExhausted: function () { events.exhausted++; }
  }, options.adapterOptions || {});
  const adapter = new w.AlphasharkStudyAdapter(adapterOptions);

  return {
    adapter: adapter,
    engine: engine,
    answerArea: answerArea,
    server: server,
    events: events,
    fetchImpl: fetchImpl
  };
}

test('prefetches a small rolling locked buffer and refills after a spawn', async function () {
  const { w } = createWindow();
  try {
    const harness = makeHarness(w, {
      prefetchSize: 2,
      questions: [
        questionPayload('AEINRT', ['RETAIN']),
        questionPayload('EOPRST', ['POSTER', 'PRESTO']),
        questionPayload('AABCELN', ['BALANCE']),
        questionPayload('DEEPRS', ['SPREAD', 'PARSED'])
      ]
    });
    const adapter = harness.adapter;
    const server = harness.server;

    await adapter.start();
    await drain();

    assert.strictEqual(adapter.pool.length, 2);
    assert.deepStrictEqual(Array.from(adapter.getPool(), function (q) { return q.alpha; }),
                           ['AEINRT', 'EOPRST']);
    assert.strictEqual(server.getCalls.length, 2, 'one rolling question per fetch');
    assert.deepStrictEqual(server.getCalls.map(function (c) { return c.numQuestions; }), [1, 1]);
    assert.ok(server.getCalls.every(function (c) { return c.lock === true; }));
    assert.ok(server.getCalls.every(function (c) { return c.isCardbox === false && c.quizid === 42; }));
    assert.strictEqual(server.submitCalls.length, 0);

    const spawned = adapter.spawnShark(adapter.getPool()[0], { lane: 1, travelMs: 5000 });
    assert.strictEqual(spawned.ok, true);
    assert.strictEqual(spawned.question.alpha, 'AEINRT');
    await drain();

    assert.deepStrictEqual(Array.from(adapter.getPool(), function (q) { return q.alpha; }),
                           ['EOPRST', 'AABCELN']);
    assert.strictEqual(server.getCalls.length, 3);
    assert.ok(w.document.getElementById('invAlphaDivAEINRT'));
  } finally {
    w.close();
  }
});

test('spawned sharks carry the user selected alphagram ordering', async function () {
  const { w } = createWindow();
  try {
    const harness = makeHarness(w, {
      prefetchSize: 1,
      questions: [questionPayload('ABCDEG', ['ABCDEG'])]
    });
    w.localStorage.gAlphaSortInput = '1';
    const adapter = harness.adapter;

    await adapter.start();
    await drain();
    const spawned = adapter.spawnShark('ABCDEG', { lane: 0, travelMs: 10000 });
    await drain();

    assert.strictEqual(spawned.ok, true);
    assert.strictEqual(spawned.question.alpha, 'ABCDEG');
    assert.strictEqual(spawned.question.displayAlpha, 'AEBCDG');
    const shark = harness.engine.getSnapshot().sharks[0];
    assert.strictEqual(shark.alpha, 'ABCDEG');
    assert.strictEqual(shark.displayAlpha, 'AEBCDG');
  } finally {
    w.close();
  }
});

test('accepted words update Current, invalid/duplicate guesses stay untouched, and solving submits once',
  async function () {
    const { w } = createWindow();
    try {
      const harness = makeHarness(w, {
        prefetchSize: 1,
        questions: [questionPayload('EOPRST', ['POSTER', 'PRESTO'])]
      });
      const adapter = harness.adapter;
      const server = harness.server;

      await adapter.start();
      await drain();
      const spawn = adapter.spawnShark('EOPRST', { lane: 0, travelMs: 10000 });
      assert.strictEqual(spawn.ok, true);
      await drain();

      const question = spawn.question;
      const first = adapter.submitWord('POSTER');
      await drain();
      assert.strictEqual(first.result.accepted, true);
      assert.strictEqual(first.result.solved, false);
      assert.deepStrictEqual(Array.from(question.unanswered), ['PRESTO']);
      assert.strictEqual(question.submitted, false);
      assert.strictEqual(server.submitCalls.length, 0);
      assert.ok(w.document.getElementById('invAlphaDivEOPRST').parentNode.id === 'invCurDiv');
      assert.strictEqual(w.document.getElementById('invWordsEOPRST').rows.length, 1);

      const invalid = adapter.submitWord('ZZZZZZ');
      const duplicate = adapter.submitWord('POSTER');
      await drain();
      assert.strictEqual(invalid.result.accepted, false);
      assert.strictEqual(invalid.result.reason, 'invalid');
      assert.strictEqual(duplicate.result.accepted, false);
      assert.strictEqual(duplicate.result.reason, 'duplicate');
      assert.strictEqual(question.wrongGuess, false);
      assert.strictEqual(w.document.getElementById('invWordsWrongEOPRST').textContent, '',
                         'typos and duplicates are not captured as wrong answers');

      assert.strictEqual(harness.engine.health, 100,
                         'typos and duplicates leave health unchanged');
      const wrong = adapter.submitWord('STOPER');
      await drain();
      assert.strictEqual(wrong.result.accepted, false);
      assert.strictEqual(wrong.result.reason, 'wrong-answer');
      assert.strictEqual(wrong.result.health, 98);
      assert.strictEqual(harness.engine.health, 98);
      assert.strictEqual(question.wrongGuess, true);
      assert.strictEqual(w.document.getElementById('invWordsWrongEOPRST').textContent,
                         ' STOPER');
      assert.strictEqual(w.document.getElementById('invAlphaDivEOPRST').parentNode.id,
                         'invCurDiv');
      assert.deepStrictEqual(Array.from(question.unanswered), ['PRESTO']);
      assert.strictEqual(question.submitted, false);
      assert.strictEqual(server.submitCalls.length, 0);

      const final = adapter.submitWord('PRESTO');
      await drain();
      assert.strictEqual(final.result.accepted, true);
      assert.strictEqual(final.result.solved, true);
      assert.strictEqual(final.events.some(function (e) { return e.type === 'shark-solved'; }), true);
      assert.strictEqual(question.submitted, true);
      assert.strictEqual(server.submitCalls.length, 1, 'solved question submits once');
      assert.strictEqual(server.submitCalls[0].question, 'EOPRST');
      assert.strictEqual(server.submitCalls[0].correct, true);
      assert.strictEqual(server.submitCalls[0].quizid, 42);
      assert.strictEqual(w.document.getElementById('invAlphaDivEOPRST').parentNode.id, 'invSolvedDiv');
      assert.strictEqual(w.document.getElementById('invWordsEOPRST').rows.length, 2);

      await adapter.stop();
      adapter.destroy();
      await drain();
      assert.strictEqual(server.submitCalls.length, 1, 'cleanup does not resubmit');
    } finally {
      w.close();
    }
  });

test('a lethal wrong answer stops the adapter and releases unresolved questions',
  async function () {
    const { w } = createWindow();
    try {
      const harness = makeHarness(w, {
        prefetchSize: 2,
        engineOptions: { maxHealth: 2 },
        questions: [
          questionPayload('EOPRST', ['POSTER', 'PRESTO']),
          questionPayload('AEINRT', ['RETAIN'])
        ]
      });
      const adapter = harness.adapter;
      const server = harness.server;

      await adapter.start();
      await drain();
      const one = adapter.spawnShark('EOPRST', { lane: 0, travelMs: 10000 });
      const two = adapter.spawnShark('AEINRT', { lane: 1, travelMs: 10000 });
      await drain();

      const outcome = adapter.submitWord('STOPER');
      await drain();
      assert.strictEqual(outcome.result.reason, 'wrong-answer');
      assert.strictEqual(outcome.result.health, 0);
      assert.deepStrictEqual(Array.from(outcome.events, function (e) { return e.type; }),
                             ['word-rejected', 'game-over']);
      assert.strictEqual(adapter.gameOver, true);
      assert.strictEqual(adapter.stopped, true);
      assert.strictEqual(one.question.submitted, false);
      assert.strictEqual(two.question.submitted, false);
      assert.strictEqual(server.submitCalls.length, 0,
                         'a wrong answer does not submit quiz progress');
      const release = server.releaseCalls[server.releaseCalls.length - 1];
      assert.deepStrictEqual(Array.from(release.releaseAlphas).sort(),
                             ['AEINRT', 'EOPRST']);
    } finally {
      w.close();
    }
  });

test('a shark miss submits wrong once and moves to Missed; game over leaves other sharks unsubmitted',
  async function () {
    const { w } = createWindow();
    try {
      const harness = makeHarness(w, {
        prefetchSize: 3,
        engineOptions: { maxHealth: 24 },
        questions: [
          questionPayload('AEINRT', ['RETAIN'], { cardbox: 1, cardboxEligible: true }),
          questionPayload('EOPRST', ['POSTER']),
          questionPayload('AABCELN', ['BALANCE'])
        ]
      });
      const adapter = harness.adapter;
      const server = harness.server;

      await adapter.start();
      await drain();
      const one = adapter.spawnShark('AEINRT', { lane: 0, travelMs: 1000 });
      const two = adapter.spawnShark('EOPRST', { lane: 1, travelMs: 10000 });
      const three = adapter.spawnShark('AABCELN', { lane: 2, travelMs: 10000 });
      await drain();

      const events = adapter.tick(1000);
      await drain();
      assert.deepStrictEqual(Array.from(events, function (e) { return e.type; }),
                             ['shark-missed', 'game-over']);
      assert.strictEqual(server.submitCalls.length, 1, 'only the shark that reached the player submits');
      assert.strictEqual(server.submitCalls[0].question, 'AEINRT');
      assert.strictEqual(server.submitCalls[0].correct, false);
      assert.strictEqual(w.document.getElementById('invAlphaDivAEINRT').parentNode.id, 'invMissedDiv');

      const release = server.releaseCalls[server.releaseCalls.length - 1];
      assert.deepStrictEqual(Array.from(release.releaseAlphas).sort(), ['AABCELN', 'EOPRST']);
      assert.strictEqual(release.numQuestions, 0);
      assert.notStrictEqual(two.question.submitted, true);
      assert.notStrictEqual(three.question.submitted, true);
      assert.strictEqual(w.document.getElementById('invAlphaDivEOPRST').parentNode.id, 'invCurDiv');
      assert.strictEqual(w.document.getElementById('invAlphaDivAABCELN').parentNode.id, 'invCurDiv');
      assert.strictEqual(harness.events.exhausted, 0);

      adapter.destroy();
      await drain();
      assert.strictEqual(server.submitCalls.length, 1, 'destroy never submits unresolved sharks wrong');
      assert.strictEqual(one.question.submitted, true);
    } finally {
      w.close();
    }
  });

test('a finite quiz signals exhaustion once after the last on-screen shark resolves',
  async function () {
    const { w } = createWindow();
  try {
      const harness = makeHarness(w, {
        prefetchSize: 1,
        questions: [questionPayload('AEINRT', ['RETAIN'])]
      });
      const adapter = harness.adapter;

      await adapter.start();
      await drain();
      adapter.spawnShark('AEINRT', { lane: 0, travelMs: 1000 });
      await drain();
      assert.strictEqual(adapter.isExhausted(), false, 'waiting for the active shark');

      adapter.submitWord('RETAIN');
      await drain();
      assert.strictEqual(adapter.isExhausted(), true);
      assert.strictEqual(harness.events.exhausted, 1);

      adapter.submitWord('RETAIN');
      await drain();
      assert.strictEqual(harness.events.exhausted, 1, 'exhaustion signals only once');
    } finally {
      w.close();
    }
  });

test('cardbox mode never signals exhaustion and releases prefetched questions with cardbox payload',
  async function () {
    const { w } = createWindow();
    try {
      const harness = makeHarness(w, {
        isCardbox: true,
        prefetchSize: 2,
        questions: [
          questionPayload('AEINRT', ['RETAIN'], { cardbox: 0 }),
          questionPayload('EOPRST', ['POSTER'], { cardbox: 1 })
        ]
      });
      const adapter = harness.adapter;
      const server = harness.server;

      await adapter.start();
      await drain();
      assert.strictEqual(adapter.eof, false);
      assert.strictEqual(harness.events.exhausted, 0);
      assert.strictEqual(server.newQuizCalls[0].isCardbox, true);
      assert.strictEqual(server.newQuizCalls[0].quizid, -1);

      await adapter.stop();
      await drain();
      assert.strictEqual(server.releaseCalls.length, 1);
      assert.strictEqual(server.releaseCalls[0].isCardbox, true);
      assert.strictEqual(server.releaseCalls[0].quizid, -1);
      assert.strictEqual(server.releaseCalls[0].numQuestions, 0);
      assert.deepStrictEqual(Array.from(server.releaseCalls[0].releaseAlphas).sort(),
                             ['AEINRT', 'EOPRST']);
      assert.strictEqual(harness.events.exhausted, 0);
    } finally {
      w.close();
    }
  });

test('blank (?) quizzes are rejected with the polite unsupported message and released',
  async function () {
    const { w } = createWindow();
    try {
      const harness = makeHarness(w, {
        prefetchSize: 1,
        questions: [questionPayload('AAIINR?', ['ANTIAIR', 'DIARIAN'])]
      });
      const adapter = harness.adapter;
      const server = harness.server;

      await adapter.start();
      await drain();

      assert.strictEqual(adapter.isUnsupported(), true);
      assert.strictEqual(adapter.getPool().length, 0);
      assert.strictEqual(harness.events.errors.length, 1);
      assert.strictEqual(harness.events.errors[0].code, 'unsupported-blank');
      assert.strictEqual(harness.events.errors[0].message,
                         'Blank quizzes are not supported in Alphashark at this time');
      assert.strictEqual(server.submitCalls.length, 0);
      assert.strictEqual(server.releaseCalls.length, 1);
      assert.deepStrictEqual(Array.from(server.releaseCalls[0].releaseAlphas), ['AAIINR?']);
      assert.strictEqual(harness.events.exhausted, 0);
      assert.strictEqual(w.document.getElementById('invAlphaDivAAIINR?'), null);
    } finally {
      w.close();
    }
  });

test('a fetch failure surfaces an error, retries with backoff, and does not signal exhaustion',
  async function () {
    const { w } = createWindow();
    try {
      const timers = [];
      const harness = makeHarness(w, {
        prefetchSize: 1,
        failGet: 1,
        questions: [questionPayload('AEINRT', ['RETAIN'])],
        adapterOptions: {
          setTimeout: function (fn, ms) {
            timers.push({ fn: fn, ms: ms });
            return timers.length;
          },
          clearTimeout: function (id) {
            if (timers[id - 1]) { timers[id - 1].cleared = true; }
          }
        }
      });
      const adapter = harness.adapter;
      const server = harness.server;

      await adapter.start();
      await drain();

      assert.strictEqual(adapter.getPool().length, 0);
      assert.strictEqual(harness.events.exhausted, 0);
      assert.strictEqual(harness.events.errors.length, 1);
      assert.strictEqual(harness.events.errors[0].source, 'getQuestions');
      assert.strictEqual(harness.events.errors[0].code, 0);
      assert.strictEqual(timers.length, 1);
      assert.strictEqual(timers[0].ms, 3000);

      timers[0].fn();
      await drain();
      assert.strictEqual(adapter.getPool().length, 1);
      assert.strictEqual(adapter.lastError, null);
      assert.strictEqual(server.getCalls.length, 2);
      assert.strictEqual(harness.events.exhausted, 0);

      await adapter.destroy();
    } finally {
      w.close();
    }
  });

test('stop ignores a late fetch response and releases the questions it returned', async function () {
  const { w } = createWindow();
  try {
    let resolveGet;
    const harness = makeHarness(w, {
      prefetchSize: 1,
      questions: []
    });
    const adapter = harness.adapter;
    const server = harness.server;

    server.pendingGet = new Promise(function (resolve) { resolveGet = resolve; });
    const startPromise = adapter.start();
    await drain();

    adapter.stop();
    resolveGet(okResponse({
      questions: [questionPayload('AEINRT', ['RETAIN'])],
      eof: false
    }));
    await startPromise;
    await drain();

    assert.strictEqual(adapter.getPool().length, 0);
    const releases = server.releaseCalls;
    assert.strictEqual(releases.length, 1);
    assert.deepStrictEqual(Array.from(releases[0].releaseAlphas), ['AEINRT']);
    assert.strictEqual(server.submitCalls.length, 0);
  } finally {
    w.close();
  }
});

test('a submission failure surfaces through the adapter and cleanup does not resubmit',
  async function () {
    const { w } = createWindow();
    try {
      const harness = makeHarness(w, {
        prefetchSize: 1,
        failSubmit: 1,
        questions: [questionPayload('AEINRT', ['RETAIN'])]
      });
      const adapter = harness.adapter;
      const server = harness.server;

      await adapter.start();
      await drain();
      const spawn = adapter.spawnShark('AEINRT', { lane: 0, travelMs: 1000 });
      await drain();
      adapter.submitWord('RETAIN');
      await drain();

      assert.strictEqual(server.submitCalls.length, 1);
      assert.strictEqual(harness.events.errors.length, 1);
      assert.strictEqual(harness.events.errors[0].source, 'submit');
      assert.strictEqual(harness.events.errors[0].code, 500);
      assert.strictEqual(spawn.question.hasHTTPError, true);
      assert.ok(spawn.question.submitErrorTimeout);

      clearTimeout(spawn.question.submitErrorTimeout);
      await adapter.stop();
      adapter.destroy();
      await drain();
      assert.strictEqual(server.submitCalls.length, 1);
    } finally {
      w.close();
    }
  });

test('wave mode fetches one locked batch, does not auto-refill, and returns the pool',
  async function () {
    const { w } = createWindow();
    try {
      const harness = makeHarness(w, {
        adapterOptions: { autoPrefetch: false },
        questions: [
          questionPayload('AEINRT', ['RETAIN']),
          questionPayload('EOPRST', ['POSTER', 'PRESTO']),
          questionPayload('AABCELN', ['BALANCE']),
          questionPayload('DEEPRS', ['SPREAD', 'PARSED']),
          questionPayload('CELNOSU', ['COUNSEL'])
        ]
      });
      const adapter = harness.adapter;
      const server = harness.server;

      await adapter.start();
      await drain();
      assert.strictEqual(server.getCalls.length, 0, 'no rolling prefetch in wave mode');
      assert.strictEqual(adapter.getPool().length, 0);

      const wave = await adapter.requestWave(4);
      await drain();
      assert.strictEqual(server.getCalls.length, 1);
      assert.strictEqual(server.getCalls[0].numQuestions, 4);
      assert.strictEqual(server.getCalls[0].lock, true);
      assert.strictEqual(server.getCalls[0].isCardbox, false);
      assert.deepStrictEqual(Array.from(wave, function (q) { return q.alpha; }),
                             ['AEINRT', 'EOPRST', 'AABCELN', 'DEEPRS']);
      assert.strictEqual(adapter.getPool().length, 4);

      const spawn = adapter.spawnShark('AEINRT', { lane: 0, travelMs: 5000 });
      await drain();
      assert.strictEqual(spawn.ok, true);
      assert.strictEqual(adapter.getPool().length, 3);
      assert.strictEqual(server.getCalls.length, 1, 'spawning does not auto-refill');

      const nextWave = await adapter.requestWave(2);
      await drain();
      assert.strictEqual(server.getCalls.length, 1, 'already enough in the pool');
      assert.strictEqual(nextWave.length, 3);
    } finally {
      w.close();
    }
  });

test('wave mode handles a short finite wave and retries a failed wave request',
  async function () {
    const { w } = createWindow();
    try {
      const harness = makeHarness(w, {
        adapterOptions: { autoPrefetch: false },
        failGet: 1,
        questions: [
          questionPayload('AEINRT', ['RETAIN']),
          questionPayload('EOPRST', ['POSTER', 'PRESTO'])
        ]
      });
      const adapter = harness.adapter;
      const server = harness.server;

      await adapter.start();
      await drain();
      assert.strictEqual(server.getCalls.length, 0);

      await assert.rejects(adapter.requestWave(4));
      assert.strictEqual(adapter.lastError.source, 'getQuestions');
      assert.strictEqual(adapter.getPool().length, 0);

      const wave = await adapter.requestWave(4);
      await drain();
      assert.deepStrictEqual(Array.from(wave, function (q) { return q.alpha; }),
                             ['AEINRT', 'EOPRST']);
      assert.strictEqual(adapter.eof, true);
      assert.strictEqual(server.getCalls.length, 2, 'failed call plus retry');
      assert.strictEqual(server.getCalls[1].numQuestions, 4);

      const again = await adapter.requestWave(4);
      await drain();
      assert.strictEqual(again.length, 2);
      assert.strictEqual(server.getCalls.length, 2, 'eof prevents another fetch');
    } finally {
      w.close();
    }
  });
