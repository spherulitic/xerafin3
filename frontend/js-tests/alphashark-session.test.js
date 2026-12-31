// Alphashark playable session integration (#942).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow, makeCanvasContext } = require('./support');

const JS = path.join(__dirname, '..', 'html', 'js');

function load(w, file, exportLine) {
  w.eval(fs.readFileSync(path.join(JS, file), 'utf8') + '\n' + (exportLine || ''));
}

function permutations(alpha, count) {
  const out = [];
  const seen = Object.create(null);
  function walk(prefix, rest) {
    if (out.length >= count) { return; }
    if (rest.length === 0) {
      if (!seen[prefix]) {
        seen[prefix] = true;
        out.push(prefix);
      }
      return;
    }
    for (let i = 0; i < rest.length && out.length < count; i++) {
      walk(prefix + rest[i], rest.slice(0, i).concat(rest.slice(i + 1)));
    }
  }
  walk('', alpha.split(''));
  return out;
}

function questionPayload(alpha, solutionCount) {
  const answers = permutations(alpha, solutionCount);
  const words = {};
  answers.forEach(function (word) {
    words[word] = ['', '', 'definition for ' + word, [0, 0], ''];
  });
  return {
    alpha: alpha,
    answers: answers,
    words: words,
    cardbox: null,
    cardboxEligible: false,
    correct: 0,
    incorrect: 0,
    nextScheduled: null
  };
}

const SORTED_ALPHAS = [
  'ABCDEF', 'ABCDEG', 'ABCDEH', 'ABCDEI',
  'ABCDEJ', 'ABCDEK', 'ABCDEL', 'ABCDEM'
];

function makeOneSolutionQuestions(count) {
  return SORTED_ALPHAS.slice(0, count).map(function (alpha) {
    return questionPayload(alpha, 1);
  });
}

function settle() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

async function drain() {
  for (let i = 0; i < 8; i++) { await settle(); }
}

function makeSessionWindow(options) {
  options = options || {};
  const { w } = createWindow();
  w.HTMLCanvasElement.prototype.getContext = function () { return makeCanvasContext(); };
  w.requestAnimationFrame = function () { return 1; };
  w.cancelAnimationFrame = function () {};

  load(w, 'alphasharkLayout.js');
  load(w, 'alphasharkAssets.js');
  load(w, 'alphasharkRenderer.js');
  load(w, 'alphasharkEngine.js', 'window.AlphasharkEngine = AlphasharkEngine;');
  load(w, 'alphasharkScheduler.js', 'window.AlphasharkScheduler = AlphasharkScheduler;');
  load(w, 'alphasharkAdapter.js',
       'window.AlphasharkStudyAdapter = AlphasharkStudyAdapter;' +
       'window.ALPHASHARK_BLANK_UNSUPPORTED_MESSAGE = ALPHASHARK_BLANK_UNSUPPORTED_MESSAGE;');
  load(w, 'panels.js');
  w.xerafin = {
    storage: { data: { overview: { currentQuiz: 42, currentQuizName: 'Session Quiz' } } },
    error: { log: { add: function () {} } }
  };
  w.generatedPanels = [];
  w.generatePanel = function (ident, data, target) {
    w.generatedPanels.push({ ident: ident, data: data, target: target });
    var panel = w.document.createElement('div');
    panel.id = 'pan_' + ident + '_' + data.variant;
    var content = w.document.createElement('div');
    content.id = 'content_pan_' + ident + '_' + data.variant;
    panel.appendChild(content);
    w.document.getElementById('root').appendChild(panel);
  };
  load(w, 'alphashark.js');

  w.localStorage.clear();
  w.localStorage.soundEnabled = options.soundEnabled === true ? 'true' : 'false';
  w.localStorage.cardboxCurrent = '0';
  w.localStorage.qQCounter = 0;
  w.localStorage.qQCorrect = 0;
  w.localStorage.qQAlpha = 0;
  w.overview = {
    data: { activeList: null },
    fetchData: function () {},
    fetchCardboxSummary: function () {},
    updateOverview: function () {}
  };
  w.gUpdateCardboxScores = function () {};
  w.gCheckMilestones = function () {};
  w.appendDebugLog = function () {};

  function okResponse(data) {
    return { ok: true, status: 200, json: function () { return Promise.resolve(data); } };
  }

  const server = {
    questions: (options.questions || []).slice(),
    getCalls: [],
    newQuizCalls: [],
    submitCalls: [],
    releaseCalls: [],
    failSubmit: options.failSubmit || 0
  };

  w.fetchWithAuth = function (url, fetchOptions) {
    const body = (fetchOptions && fetchOptions.body)
      ? JSON.parse(fetchOptions.body) : {};
    if (url === 'newQuiz') {
      server.newQuizCalls.push(body);
      return Promise.resolve(okResponse({ quizName: 'Session Quiz', score: 0 }));
    }
    if (url === 'getQuestions') {
      if (Array.isArray(body.releaseAlphas)) {
        server.releaseCalls.push(body);
        return Promise.resolve(okResponse({ questions: [], eof: false }));
      }
      server.getCalls.push(body);
      const wanted = body.numQuestions || 0;
      const questions = server.questions.splice(0, wanted);
      return Promise.resolve(okResponse({
        questions: questions,
        eof: questions.length < wanted
      }));
    }
    if (url === 'submitQuestion') {
      server.submitCalls.push(body);
      if (server.failSubmit > 0) {
        server.failSubmit--;
        return Promise.reject(new Error('HTTP 500'));
      }
      return Promise.resolve(okResponse({
        qAnswered: 1, startScore: 0, score: 0, cardboxUpdated: false,
        aux: { alpha: body.question, aux: {} }
      }));
    }
    return Promise.reject(new Error('unexpected request ' + url));
  };

  w.initAlphashark({ quizid: 42, quizname: 'Session Quiz' });
  const game = w.alphashark;
  // gCreateElemArray looks up the shared tab panes by global name in browsers.
  w.invCurDiv = w.document.getElementById('invCurDiv');
  w.invSolvedDiv = w.document.getElementById('invSolvedDiv');
  w.invMissedDiv = w.document.getElementById('invMissedDiv');
  game.renderer.resize(800, 500, 1);
  return { w: w, game: game, server: server };
}

function pressEnter(w, element) {
  element.dispatchEvent(new w.KeyboardEvent('keydown', {
    key: 'Enter', code: 'Enter', which: 13, keyCode: 13,
    bubbles: true, cancelable: true
  }));
}

function submitWord(w, word) {
  const box = w.document.getElementById('answerBox');
  box.value = word;
  pressEnter(w, box);
}

async function start(harness) {
  await harness.game.startGame();
  await drain();
  return harness.game;
}

function loadSpeciesImages(game) {
  const manifest = game.renderer.assetManifest || {};
  Object.keys(manifest).forEach(function (key) {
    if (manifest[key] && manifest[key].species) {
      game.renderer.images[key] = {};
    }
  });
}

test('starts a wave, spawns sharks, accepts solutions, and reaches quiz complete',
  async function () {
    const harness = makeSessionWindow({
      questions: [
        questionPayload('ABCDEF', 1),
        questionPayload('ABCDEG', 2)
      ]
    });
    const w = harness.w;
    const game = harness.game;
    const server = harness.server;
    const played = [];
    w.localStorage.soundEnabled = 'true';
    w.Audio = function (src) {
      this.src = src;
      this.currentTime = 0;
      this.pause = function () {};
      this.play = function () { played.push(src); return Promise.resolve(); };
    };
    try {
      await start(harness);
      assert.strictEqual(game.state, 'active');
      assert.strictEqual(server.getCalls.length, 1);
      assert.strictEqual(server.getCalls[0].numQuestions, 4);
      assert.strictEqual(server.getCalls[0].lock, true);
      assert.strictEqual(w.document.getElementById('alphasharkStartOverlay').hidden, true);
      const box = w.document.getElementById('answerBox');
      assert.strictEqual(box.disabled, false);
      assert.strictEqual(w.document.activeElement, box);
      assert.strictEqual(w.document.getElementById('alphasharkWaveBanner').textContent, 'Wave 1');
      assert.strictEqual(w.document.getElementById('alphasharkWaveBanner').hidden, false);

      game.onFrame(0, 1000);
      let snapshot = game.getRenderSnapshot();
      assert.strictEqual(snapshot.sharks.length, 1);
      assert.strictEqual(snapshot.sharks[0].alpha, 'ABCDEG');
      const twoWords = snapshot.sharks[0].answers.slice();

      submitWord(w, 'ZZZZZZ');
      assert.strictEqual(box.classList.contains('flashTypo'), true);
      assert.strictEqual(box.classList.contains('flashWrong'), false,
                         'letters with no matching alphagram use the typo flash');
      assert.strictEqual(server.submitCalls.length, 0);

      submitWord(w, twoWords[0]);
      await drain();
      assert.strictEqual(box.classList.contains('flashCorrect'), true);
      assert.strictEqual(w.document.getElementById('invAlphaDivABCDEG').parentNode.id,
                         'invCurDiv');
      submitWord(w, twoWords[1]);
      await drain();
      assert.strictEqual(server.submitCalls.length, 1);
      assert.strictEqual(server.submitCalls[0].correct, true);
      assert.strictEqual(w.document.getElementById('invAlphaDivABCDEG').parentNode.id,
                         'invSolvedDiv');
      assert.ok(played.some(function (src) { return src.indexOf('laserShot') !== -1; }));
      assert.ok(played.some(function (src) { return src.indexOf('chimeMilestone') !== -1; }));
      assert.ok(game.getRenderSnapshot().score > 0);

      game.onFrame(6400, 2000);
      snapshot = game.getRenderSnapshot();
      assert.strictEqual(snapshot.sharks.length, 1);
      assert.strictEqual(snapshot.sharks[0].alpha, 'ABCDEF');

      submitWord(w, 'ABCDEF');
      await drain();
      assert.strictEqual(server.submitCalls.length, 2);
      assert.strictEqual(w.document.getElementById('invAlphaDivABCDEF').parentNode.id,
                         'invSolvedDiv');

      game.onFrame(0, 3000);
      await drain();
      assert.strictEqual(game.state, 'complete');
      assert.strictEqual(game.completionReason, 'exhausted');
      assert.strictEqual(game.getRenderSnapshot().status, 'quiz-complete');
      assert.strictEqual(box.disabled, true);
      assert.strictEqual(w.document.getElementById('rightButton').textContent, 'New Game');
      assert.strictEqual(w.document.getElementById('leftButton').disabled, true);
      assert.strictEqual(w.document.getElementById('rightButton').disabled, false);
      assert.strictEqual(w.document.querySelectorAll('#invSolvedDiv .invAlphaDiv').length, 2,
                         'completed review stays visible after the game');
    } finally {
      game.destroy();
      w.close();
    }
  });

test('starting a session passes saved Alphashark preferences to the scheduler',
  async function () {
    const harness = makeSessionWindow({ questions: [questionPayload('ABCDEF', 1)] });
    const w = harness.w;
    const game = harness.game;
    try {
      w.getAlphasharkSchedulerConfig = function () {
        return { swimSpeedFactor: 0.6, spawnSpeedFactor: 1.4, workloadFactor: 0.867 };
      };
      await start(harness);
      assert.strictEqual(game.scheduler.config.swimSpeedFactor, 0.6);
      assert.strictEqual(game.scheduler.config.spawnSpeedFactor, 1.4);
      assert.strictEqual(game.scheduler.config.workloadFactor, 0.867);
    } finally {
      game.destroy();
      w.close();
    }
  });

test('the session renders sharks with the user selected alphagram ordering',
  async function () {
    const harness = makeSessionWindow({ questions: [questionPayload('ABCDEG', 1)] });
    const w = harness.w;
    const game = harness.game;
    try {
      w.localStorage.gAlphaSortInput = '1';
      await start(harness);
      game.onFrame(0, 1000);
      const shark = game.getRenderSnapshot().sharks[0];
      assert.strictEqual(shark.alpha, 'ABCDEG');
      assert.strictEqual(shark.displayAlpha, 'AEBCDG');

      game.renderer.render(1000);
      const drawn = game.renderer.ctx.ops
        .filter(function (op) { return op.op === 'text'; })
        .map(function (op) { return op.text; });
      assert.ok(drawn.includes('AEBCDG'));
      assert.strictEqual(drawn.includes('ABCDEG'), false);
    } finally {
      game.destroy();
      w.close();
    }
  });

test('answer flashes distinguish correct, wrong answers, typos, and duplicates',
  async function () {
    const harness = makeSessionWindow({ questions: [questionPayload('ABCDEG', 2)] });
    const w = harness.w;
    const game = harness.game;
    const server = harness.server;
    try {
      await start(harness);
      game.onFrame(0, 1000);
      const box = w.document.getElementById('answerBox');
      const shark = game.getRenderSnapshot().sharks[0];
      assert.strictEqual(shark.alpha, 'ABCDEG');
      const acceptedWord = shark.answers[0];
      const wrongAnswer = 'GABCDE';
      assert.ok(shark.answers.indexOf(wrongAnswer) === -1);

      submitWord(w, acceptedWord);
      await drain();
      assert.strictEqual(box.classList.contains('flashCorrect'), true);
      assert.strictEqual(box.classList.contains('flashWrong'), false);
      assert.strictEqual(box.classList.contains('flashTypo'), false);

      submitWord(w, wrongAnswer);
      assert.strictEqual(box.classList.contains('flashWrong'), true,
                         'a word matching a shark alphagram but not a solution is wrong');
      assert.strictEqual(box.classList.contains('flashTypo'), false);
      assert.strictEqual(box.classList.contains('flashCorrect'), false);
      assert.strictEqual(game.getRenderSnapshot().health, 98,
                         'a true wrong answer costs 2 health');
      assert.strictEqual(w.document.getElementById('invWordsWrongABCDEG').textContent,
                         ' ' + wrongAnswer);
      assert.strictEqual(w.document.getElementById('invAlphaDivABCDEG').parentNode.id,
                         'invCurDiv');
      assert.strictEqual(server.submitCalls.length, 0);

      submitWord(w, 'ZZZZZZ');
      assert.strictEqual(box.classList.contains('flashTypo'), true,
                         'letters with no matching alphagram use the typo flash');
      assert.strictEqual(box.classList.contains('flashWrong'), false);
      assert.strictEqual(game.getRenderSnapshot().health, 98,
                         'typos do not damage health');

      submitWord(w, acceptedWord);
      assert.strictEqual(box.classList.contains('flashDuplicate'), true);
      assert.strictEqual(box.classList.contains('flashTypo'), false);
      assert.strictEqual(game.getRenderSnapshot().health, 98,
                         'duplicates do not damage health');
    } finally {
      game.destroy();
      w.close();
    }
  });

test('pause freezes state, End releases the run, and New Game restarts cleanly',
  async function () {
    const harness = makeSessionWindow({ questions: makeOneSolutionQuestions(8) });
    const w = harness.w;
    const game = harness.game;
    const server = harness.server;
    try {
      await start(harness);
      game.onFrame(0, 1000);
      const box = w.document.getElementById('answerBox');
      const oldEngine = game.engine;
      const oldAdapter = game.adapter;

      w.document.getElementById('leftButton').click();
      assert.strictEqual(game.state, 'paused');
      assert.strictEqual(game.engine.status, 'paused');
      assert.strictEqual(box.disabled, true);
      assert.strictEqual(w.document.getElementById('leftButton').textContent, 'Resume');
      assert.strictEqual(w.document.getElementById('rightButton').textContent, 'End');
      const progress = game.getRenderSnapshot().sharks[0].progress;
      game.onFrame(1000, 2000);
      assert.strictEqual(game.getRenderSnapshot().sharks[0].progress, progress);

      w.document.getElementById('leftButton').click();
      assert.strictEqual(game.state, 'active');
      assert.strictEqual(game.engine.status, 'running');
      assert.strictEqual(box.disabled, false);
      assert.strictEqual(w.document.activeElement, box);
      game.onFrame(100, 2500);
      assert.ok(game.getRenderSnapshot().sharks[0].progress > progress);

      w.document.getElementById('rightButton').click();
      assert.strictEqual(game.state, 'ended');
      assert.strictEqual(game.engine.status, 'ended');
      assert.strictEqual(game.getRenderSnapshot().status, 'ended');
      assert.strictEqual(box.disabled, true);
      assert.strictEqual(w.document.getElementById('rightButton').textContent, 'New Game');
      assert.strictEqual(w.document.getElementById('leftButton').disabled, true);
      await drain();
      assert.strictEqual(server.submitCalls.length, 0, 'End does not mark active sharks wrong');
      assert.strictEqual(oldAdapter.stopped, true);

      await game.onEndButton();
      await drain();
      assert.strictEqual(game.state, 'active');
      assert.notStrictEqual(game.engine, oldEngine);
      assert.strictEqual(game.getRenderSnapshot().score, 0);
      assert.strictEqual(box.disabled, false);
      assert.strictEqual(w.document.activeElement, box);
      assert.strictEqual(w.document.getElementById('rightButton').textContent, 'End');
      assert.strictEqual(w.document.getElementById('invSolvedDiv').children.length, 0);
      assert.strictEqual(w.document.getElementById('invMissedDiv').children.length, 0);
      assert.strictEqual(w.document.getElementById('invCurDiv').children.length, 2,
                         'previous entries stay until the panel is destroyed');
    } finally {
      game.destroy();
      w.close();
    }
  });

test('mute button toggles soundEnabled, pauses active sounds, and blocks new playback',
  async function () {
    const harness = makeSessionWindow({
      questions: makeOneSolutionQuestions(4),
      soundEnabled: true
    });
    const w = harness.w;
    const game = harness.game;
    const played = [];
    const paused = [];
    w.Audio = function (src) {
      this.src = src;
      this.currentTime = 0;
      this.pause = function () { paused.push(src); };
      this.play = function () { played.push(src); return Promise.resolve(); };
    };
    try {
      await start(harness);
      const button = w.document.getElementById('alphasharkMuteButton');
      assert.strictEqual(button.getAttribute('aria-pressed'), 'false');
      assert.ok(button.textContent.indexOf('Sound') !== -1);
      assert.strictEqual(button.title, 'Mute sound');

      game._playSound('laser');
      assert.deepStrictEqual(played, ['audio/laserShot.mp3']);
      const pausesBefore = paused.length;

      button.click();
      assert.strictEqual(w.localStorage.soundEnabled, 'false');
      assert.strictEqual(button.getAttribute('aria-pressed'), 'true');
      assert.ok(button.textContent.indexOf('Muted') !== -1);
      assert.strictEqual(button.title, 'Unmute sound');
      assert.ok(paused.length > pausesBefore, 'muting pauses active sounds');
      const countWhileMuted = played.length;
      game._playSound('laser');
      assert.strictEqual(played.length, countWhileMuted, 'muted sounds do not play');

      button.click();
      assert.strictEqual(w.localStorage.soundEnabled, 'true');
      assert.strictEqual(button.getAttribute('aria-pressed'), 'false');
      assert.strictEqual(button.title, 'Mute sound');
      game._playSound('chomp');
      assert.strictEqual(played[played.length - 1], 'audio/chomp.mp3');
    } finally {
      game.destroy();
      w.close();
    }
  });

test('terminal review tabs support keyboard navigation without affecting the game',
  async function () {
    const harness = makeSessionWindow({ questions: makeOneSolutionQuestions(8) });
    const w = harness.w;
    const game = harness.game;
    try {
      await start(harness);
      game.onFrame(0, 1000);
      game.endGame();
      await drain();
      assert.strictEqual(game.state, 'ended');
      assert.strictEqual(w.document.getElementById('rightButton').textContent, 'New Game');
      assert.strictEqual(w.document.activeElement, w.document.getElementById('rightButton'));

      const tabs = w.document.getElementById('invTabs');
      assert.strictEqual(tabs.getAttribute('role'), 'tablist');
      const cur = tabs.querySelector('a[href="#invCurDiv"]');
      const solved = tabs.querySelector('a[href="#invSolvedDiv"]');
      cur.focus();
      cur.dispatchEvent(new w.KeyboardEvent('keydown', {
        key: 'ArrowRight', bubbles: true, cancelable: true
      }));
      assert.strictEqual(w.document.activeElement, solved);
      assert.strictEqual(solved.getAttribute('aria-selected'), 'true');
      assert.strictEqual(game.state, 'ended', 'review navigation does not resume play');
    } finally {
      game.destroy();
      w.close();
    }
  });

test('review entries persist across New Game and append until the panel is destroyed',
  async function () {
    const harness = makeSessionWindow({ questions: makeOneSolutionQuestions(8) });
    const w = harness.w;
    const game = harness.game;
    try {
      await start(harness);
      game.onFrame(0, 1000);
      let snapshot = game.getRenderSnapshot();
      submitWord(w, snapshot.sharks[0].answers[0]);
      await drain();
      assert.strictEqual(w.document.querySelectorAll('#invSolvedDiv .invAlphaDiv').length, 1);

      game.endGame();
      await drain();
      assert.strictEqual(w.document.querySelectorAll('#invSolvedDiv .invAlphaDiv').length, 1);

      await game.startGame();
      await drain();
      assert.strictEqual(game.state, 'active');
      assert.strictEqual(w.document.querySelectorAll('#invSolvedDiv .invAlphaDiv').length, 1,
                         'old review remains when the new game starts');

      game.onFrame(0, 2000);
      snapshot = game.getRenderSnapshot();
      assert.ok(snapshot.sharks.length >= 1);
      submitWord(w, snapshot.sharks[0].answers[0]);
      await drain();
      assert.strictEqual(w.document.querySelectorAll('#invSolvedDiv .invAlphaDiv').length, 2,
                         'new answers append to the same AnswerArea');
    } finally {
      game.destroy();
      w.close();
    }
  });

test('a completed submission is not resubmitted after End, New Game, or panel close',
  async function () {
    const harness = makeSessionWindow({ questions: makeOneSolutionQuestions(8) });
    const w = harness.w;
    const game = harness.game;
    const server = harness.server;
    try {
      await start(harness);
      game.onFrame(0, 1000);
      const snapshot = game.getRenderSnapshot();
      submitWord(w, snapshot.sharks[0].answers[0]);
      await drain();
      assert.strictEqual(server.submitCalls.length, 1);
      assert.strictEqual(server.submitCalls[0].correct, true);

      game.endGame();
      await drain();
      assert.strictEqual(server.submitCalls.length, 1);

      await game.startGame();
      await drain();
      assert.strictEqual(game.state, 'active');
      assert.strictEqual(server.submitCalls.length, 1);

      game.destroy();
      await drain();
      assert.strictEqual(game.state, 'destroyed');
      assert.strictEqual(server.submitCalls.length, 1);
    } finally {
      game.destroy();
      w.close();
    }
  });

test('a failed submission keeps retrying after panel close and still updates progress',
  async function () {
    const harness = makeSessionWindow({
      questions: [questionPayload('ABCDEF', 1)],
      failSubmit: 1
    });
    const w = harness.w;
    const game = harness.game;
    const server = harness.server;
    const timers = [];
    const nativeSetTimeout = w.setTimeout;
    w.setTimeout = function (fn, ms) {
      timers.push({ fn: fn, ms: ms });
      return timers.length;
    };
    try {
      await start(harness);
      game.onFrame(0, 1000);
      const snapshot = game.getRenderSnapshot();
      submitWord(w, snapshot.sharks[0].answers[0]);
      await drain();
      assert.strictEqual(server.submitCalls.length, 1);
      assert.strictEqual(server.submitCalls[0].correct, true);
      const retry = timers.filter(function (timer) { return timer.ms === 10000; }).pop();
      assert.ok(retry, 'the failed submission scheduled a retry');

      game.destroy();
      await drain();
      assert.strictEqual(game.state, 'destroyed');
      assert.strictEqual(server.submitCalls.length, 1);

      retry.fn();
      await drain();
      assert.strictEqual(server.submitCalls.length, 2);
      assert.strictEqual(server.submitCalls[1].question, 'ABCDEF');
      assert.strictEqual(server.submitCalls[1].correct, true);
      assert.strictEqual(game.state, 'destroyed', 'the retry does not resurrect the UI');
    } finally {
      w.setTimeout = nativeSetTimeout;
      game.destroy();
      w.close();
    }
  });

test('narrow laptop-sized stages keep playing without an expand prompt',
  async function () {
    const harness = makeSessionWindow({ questions: [questionPayload('ABCDEF', 1)] });
    const w = harness.w;
    const game = harness.game;
    try {
      await start(harness);
      game.onFrame(0, 1000);
      const box = w.document.getElementById('answerBox');
      assert.strictEqual(w.document.getElementById('alphasharkSizePrompt'), null);

      game.renderer.resize(360, 240, 1);
      assert.strictEqual(game.state, 'active');
      assert.strictEqual(game.engine.status, 'running');
      assert.strictEqual(box.disabled, false);
      const progress = game.getRenderSnapshot().sharks[0].progress;
      game.onFrame(1000, 2000);
      assert.ok(game.getRenderSnapshot().sharks[0].progress > progress,
                'the game keeps moving at a narrow stage size');

      w.document.getElementById('leftButton').click();
      assert.strictEqual(game.state, 'paused');
      game.renderer.resize(800, 500, 1);
      assert.strictEqual(game.state, 'paused', 'manual pause persists across resize');
      assert.strictEqual(w.document.getElementById('leftButton').textContent, 'Resume');
      w.document.getElementById('leftButton').click();
      assert.strictEqual(game.state, 'active');
    } finally {
      game.destroy();
      w.close();
    }
  });

test('misses reduce health to zero, move questions to Missed, and stop the session',
  async function () {
    const harness = makeSessionWindow({
      questions: [
        questionPayload('ABCDEF', 1),
        questionPayload('ABCDEG', 1),
        questionPayload('ABCDEH', 1)
      ]
    });
    const w = harness.w;
    const game = harness.game;
    const server = harness.server;
    try {
      await start(harness);
      loadSpeciesImages(game);
      let now = 1000;
      game.onFrame(0, now);
      now += 1000;
      game.engine.health = 72; // three -24 misses end the game
      for (let miss = 0; miss < 3; miss++) {
        game.onFrame(20000, now);
        now += 1000;
        if (miss < 2) {
          assert.strictEqual(game.state, 'bite');
          assert.strictEqual(game.engine.health, 48 - miss * 24);
          game.onFrame(1500, now);
          now += 1500;
          assert.strictEqual(game.state, 'bite-splash');
          w.document.getElementById('alphasharkContinueButton').click();
          assert.strictEqual(game.state, 'active');
          game.onFrame(100000, now);
          now += 1000;
          assert.strictEqual(game.getRenderSnapshot().sharks.length, 1);
        }
      }
      await drain();

      assert.strictEqual(game.state, 'bite');
      assert.strictEqual(game.engine.status, 'game-over');
      assert.strictEqual(game.getRenderSnapshot().status, 'running',
                         'overlay waits for the swallow and bite review');
      assert.strictEqual(game.getRenderSnapshot().health, 0);
      assert.strictEqual(server.submitCalls.length, 3);
      assert.strictEqual(server.submitCalls.every(function (c) { return c.correct === false; }),
                         true);
      assert.strictEqual(w.document.getElementById('answerBox').disabled, true);
      assert.strictEqual(w.document.getElementById('rightButton').disabled, true);
      assert.strictEqual(w.document.querySelectorAll('#invMissedDiv .invAlphaDiv').length, 3);

      game.onFrame(1500, now);
      assert.strictEqual(game.state, 'bite-splash',
                         'the fatal miss shows the bite review before game over');
      assert.strictEqual(game.getRenderSnapshot().status, 'running');
      assert.strictEqual(w.document.querySelector('.alphasharkBiteSplash h3').textContent,
                         'Barracuda Bite!');
      assert.ok(w.document.body.textContent.indexOf('Health: 0%') !== -1);
      assert.strictEqual(w.document.querySelectorAll(
        '.alphasharkBiteAnswerMissing').length, 1);
      assert.notStrictEqual(w.document.getElementById('rightButton').textContent,
                            'New Game', 'game over waits for the bite review');

      w.document.getElementById('alphasharkContinueButton').click();
      assert.strictEqual(game.state, 'game-over');
      assert.strictEqual(game.getRenderSnapshot().status, 'game-over');
      assert.strictEqual(w.document.getElementById('rightButton').textContent, 'New Game');
      assert.strictEqual(w.document.getElementById('leftButton').disabled, true);
      assert.strictEqual(w.document.querySelectorAll('#invMissedDiv .invAlphaDiv').length, 3,
                         'missed review stays visible after game over');
    } finally {
      game.destroy();
      w.close();
    }
  });

test('a non-fatal miss pauses the board, shows a bite splash, and resumes in place',
  async function () {
    const harness = makeSessionWindow({
      questions: [questionPayload('ABCDEF', 1), questionPayload('ABCDEG', 1)]
    });
    const w = harness.w;
    const game = harness.game;
    const played = [];
    w.localStorage.soundEnabled = 'true';
    w.Audio = function (src) {
      this.src = src;
      this.currentTime = 0;
      this.pause = function () {};
      this.play = function () { played.push(src); return Promise.resolve(); };
    };
    try {
      await start(harness);
      game.onFrame(0, 1000);
      game.onFrame(6400, 2000); // second shark spawns while the first is active
      assert.strictEqual(game.getRenderSnapshot().sharks.length, 2);

      game.onFrame(14000, 3000); // first shark reaches the player; second is mid-lane
      assert.strictEqual(game.state, 'bite');
      assert.strictEqual(game.engine.status, 'running');
      assert.strictEqual(game.engine.health, 76,
                         'a flat -24 miss leaves 76 health from full');
      assert.ok(played.some(function (src) { return src.indexOf('chomp.mp3') !== -1; }),
                'miss plays the chomp sound');
      assert.strictEqual(played.some(function (src) { return src.indexOf('thePling') !== -1; }), false);
      const before = game.getRenderSnapshot().sharks[0].progress;
      assert.strictEqual(w.document.getElementById('answerBox').disabled, true);

      game.onFrame(500, 4000);
      assert.strictEqual(game.state, 'bite');
      assert.strictEqual(game.getRenderSnapshot().sharks[0].progress, before,
                         'other sharks freeze during the swallow');

      game.onFrame(500, 5000);
      assert.strictEqual(game.state, 'bite', 'swallow animation ends before the pause');
      game.onFrame(400, 5400);
      assert.strictEqual(game.state, 'bite', '500ms pause before the bite splash');
      game.onFrame(100, 5500);
      assert.strictEqual(game.state, 'bite-splash');
      assert.strictEqual(w.document.getElementById('alphasharkStartOverlay').hidden, false);
      assert.strictEqual(w.document.querySelector('.alphasharkBiteSplash h3').textContent,
                         'Shark Bite!');
      assert.ok(w.document.body.textContent.indexOf('Health: 76%') !== -1);
      assert.strictEqual(w.document.querySelectorAll(
        '.alphasharkBiteAnswerMissing').length, 1);
      assert.strictEqual(w.document.querySelectorAll(
        '.alphasharkBiteAnswerCorrect').length, 0);
      assert.strictEqual(w.document.getElementById('alphasharkStartStatus').textContent,
                         'Take a breath. Press Enter or click Continue to resume.');
      assert.ok(w.document.getElementById('alphasharkContinueButton'));
      assert.strictEqual(w.document.getElementById('rightButton').textContent, 'End');
      assert.strictEqual(w.document.getElementById('rightButton').disabled, false);

      game.onFrame(500, 6000);
      assert.strictEqual(game.state, 'bite-splash');
      assert.strictEqual(game.getRenderSnapshot().sharks[0].progress, before);

      w.document.getElementById('alphasharkContinueButton').click();
      assert.strictEqual(game.state, 'active');
      assert.strictEqual(w.document.getElementById('alphasharkStartOverlay').hidden, true);
      assert.strictEqual(w.document.getElementById('answerBox').disabled, false);
      assert.strictEqual(w.document.activeElement, w.document.getElementById('answerBox'));
      const afterResume = game.getRenderSnapshot().sharks[0].progress;
      assert.strictEqual(afterResume, before, 'resumes exactly where it left off');
      game.onFrame(100, 7000);
      assert.ok(game.getRenderSnapshot().sharks[0].progress > afterResume);
    } finally {
      game.destroy();
      w.close();
    }
  });

test('bite splash lists typed answers green and missing answers red with updated health',
  async function () {
    const harness = makeSessionWindow({ questions: [questionPayload('ABCDEG', 2)] });
    const w = harness.w;
    const game = harness.game;
    try {
      await start(harness);
      game.onFrame(0, 1000);
      const shark = game.getRenderSnapshot().sharks[0];
      const answers = shark.answers.slice();
      assert.strictEqual(answers.length, 2);

      game.engine.health = 50;
      submitWord(w, answers[0]);
      await drain();
      assert.strictEqual(game.getRenderSnapshot().health, 51,
                         'an accepted answer heals +1');

      game.onFrame(100000, 2000);
      assert.strictEqual(game.state, 'bite');
      assert.strictEqual(game.getRenderSnapshot().health, 27,
                         'the missed shark costs a flat 24 health');
      game.onFrame(1500, 3000);
      assert.strictEqual(game.state, 'bite-splash');
      assert.ok(w.document.body.textContent.indexOf('Health: 27%') !== -1);

      const correct = w.document.querySelectorAll('.alphasharkBiteAnswerCorrect');
      const missing = w.document.querySelectorAll('.alphasharkBiteAnswerMissing');
      assert.strictEqual(correct.length, 1);
      assert.strictEqual(missing.length, 1);
      assert.strictEqual(correct[0].textContent, answers[0]);
      assert.strictEqual(missing[0].textContent, answers[1]);
      assert.strictEqual(correct[0].getAttribute('aria-label'),
                         answers[0] + ' (correct)');
      assert.strictEqual(missing[0].getAttribute('aria-label'),
                         answers[1] + ' (missed)');
      assert.strictEqual(w.document.querySelector(
        '.alphasharkBiteAlpha').textContent, shark.alpha);
    } finally {
      game.destroy();
      w.close();
    }
  });

test('bite splash names the fish that actually missed', async function () {
  const harness = makeSessionWindow({ questions: [questionPayload('ABCD', 1)] });
  const w = harness.w;
  const game = harness.game;
  try {
    await start(harness);
    loadSpeciesImages(game);
    game.onFrame(0, 1000);
    game.engine.health = 50;
    game.onFrame(100000, 2000);
    game.onFrame(1500, 3000);
    assert.strictEqual(game.state, 'bite-splash');
    assert.strictEqual(w.document.querySelector('.alphasharkBiteSplash h3').textContent,
                       'Jellyfish Sting!');
    assert.strictEqual(w.document.body.textContent.indexOf('Shark Bite!'), -1);
    assert.ok(w.document.body.textContent.indexOf('Health: 26%') !== -1);

    w.document.getElementById('alphasharkContinueButton').click();
    assert.strictEqual(game.state, 'active');
  } finally {
    game.destroy();
    w.close();
  }
});

test('a multi-fish bite names each fish under a generic heading', async function () {
  const harness = makeSessionWindow({ questions: [questionPayload('ABCD', 1)] });
  const w = harness.w;
  const game = harness.game;
  try {
    await start(harness);
    game._renderBiteSplash(40, 100, [
      { alpha: 'ABCD', species: 'lionfish', answers: ['ABCD'], typedAnswers: [] },
      { alpha: 'EFGH', species: 'jellyfish', answers: ['EFGH'], typedAnswers: [] }
    ], false);
    assert.strictEqual(w.document.querySelector('.alphasharkBiteSplash h3').textContent,
                       'Fish Attack!');
    assert.deepStrictEqual(
      Array.from(w.document.querySelectorAll('.alphasharkBiteFish')).map(function (el) {
        return el.textContent;
      }),
      ['Lionfish', 'Jellyfish']);
  } finally {
    game.destroy();
    w.close();
  }
});

test('a wrong answer that empties health ends the game', async function () {
  const harness = makeSessionWindow({ questions: [questionPayload('ABCDEG', 2)] });
  const w = harness.w;
  const game = harness.game;
  try {
    await start(harness);
    game.onFrame(0, 1000);
    const shark = game.getRenderSnapshot().sharks[0];
    const wrongAnswer = 'GABCDE';
    assert.ok(shark.answers.indexOf(wrongAnswer) === -1);

    game.engine.health = 2;
    submitWord(w, wrongAnswer);
    await drain();
    assert.strictEqual(game.state, 'dying');
    assert.strictEqual(game.engine.status, 'game-over');
    assert.strictEqual(game.getRenderSnapshot().health, 0);
    assert.strictEqual(game.getRenderSnapshot().status, 'running',
                       'overlay waits for the swallow animation');
    assert.strictEqual(w.document.getElementById('answerBox').disabled, true);

    game.onFrame(1000, 2000);
    await drain();
    assert.strictEqual(game.state, 'game-over');
    assert.strictEqual(game.getRenderSnapshot().status, 'game-over');
    assert.strictEqual(w.document.getElementById('rightButton').textContent, 'New Game');
  } finally {
    game.destroy();
    w.close();
  }
});

test('a completed wave loads the next locked wave and then reaches quiz complete',
  async function () {
    const alphas = ['ABCDEF', 'ABCDEG', 'ABCDEH', 'ABCDEI', 'ABCDEJ'];
    const harness = makeSessionWindow({
      questions: alphas.map(function (alpha) { return questionPayload(alpha, 1); })
    });
    const w = harness.w;
    const game = harness.game;
    try {
      await start(harness);
      assert.strictEqual(harness.server.getCalls.length, 1);
      assert.strictEqual(harness.server.getCalls[0].numQuestions, 4);
      let now = 1000;
      for (let i = 0; i < 4; i++) {
        game.onFrame(100000, now);
        now += 1000;
        const snapshot = game.getRenderSnapshot();
        assert.strictEqual(snapshot.sharks.length, 1);
        const shark = snapshot.sharks[0];
        submitWord(w, shark.answers[0]);
        await drain();
        assert.strictEqual(game.state, 'active');
      }

      game.onFrame(0, now);
      now += 1000;
      assert.strictEqual(game.state, 'wave-splash');
      assert.strictEqual(w.document.getElementById('alphasharkStartOverlay').hidden, false);
      assert.strictEqual(w.document.getElementById('alphasharkStartStatus').textContent,
                         'Take a breath. Press Enter or click Continue when ready.');
      assert.ok(w.document.getElementById('alphasharkContinueButton'));
      assert.strictEqual(w.document.querySelector('.alphasharkWaveSplash h3').textContent,
                         'Wave 1 Complete');
      assert.strictEqual(harness.server.getCalls.length, 1,
                         'next wave is not fetched until Continue');

      w.document.getElementById('alphasharkContinueButton').click();
      assert.strictEqual(game.state, 'loading-wave');
      await drain();
      assert.strictEqual(game.state, 'active');
      assert.strictEqual(game.scheduler.waveNumber, 2);
      assert.strictEqual(w.document.getElementById('alphasharkStartOverlay').hidden, true);
      assert.strictEqual(harness.server.getCalls.length, 2);
      assert.strictEqual(harness.server.getCalls[1].numQuestions, 6);
      assert.strictEqual(harness.server.getCalls[1].lock, true);

      game.onFrame(0, now);
      now += 1000;
      const finalShark = game.getRenderSnapshot().sharks[0];
      assert.ok(finalShark);
      submitWord(w, finalShark.answers[0]);
      await drain();
      game.onFrame(0, now);
      await drain();
      assert.strictEqual(game.state, 'complete');
      assert.strictEqual(game.getRenderSnapshot().status, 'quiz-complete');
      assert.strictEqual(harness.server.getCalls.length, 2);
    } finally {
      game.destroy();
      w.close();
    }
  });

test('victory completionReason maps to the victory snapshot', async function () {
  const harness = makeSessionWindow({ questions: [questionPayload('ABCDEF', 1)] });
  const w = harness.w;
  const game = harness.game;
  try {
    await start(harness);
    game.state = 'complete';
    game.completionReason = 'victory';
    game.scheduler = { config: { maxWaves: 25 } };
    const snapshot = game.getRenderSnapshot();
    assert.strictEqual(snapshot.status, 'victory');
    assert.strictEqual(snapshot.maxWaves, 25);
  } finally {
    game.destroy();
    w.close();
  }
});

test('Enter starts from the shared input, and Enter restarts from an ended state', async function () {
  const harness = makeSessionWindow({ questions: makeOneSolutionQuestions(8) });
  const w = harness.w;
  const game = harness.game;
  try {
    const box = w.document.getElementById('answerBox');
    assert.strictEqual(w.document.activeElement, box);
    pressEnter(w, box);
    await drain();
    assert.strictEqual(game.state, 'active');
    assert.strictEqual(w.document.getElementById('alphasharkStartOverlay').hidden, true);
    assert.strictEqual(w.document.activeElement, box);

    game.onFrame(0, 1000);
    game.endGame();
    assert.strictEqual(game.state, 'ended');
    assert.strictEqual(w.document.activeElement, w.document.getElementById('rightButton'));
    pressEnter(w, w.document.body);
    await drain();
    assert.strictEqual(game.state, 'active');
    assert.strictEqual(w.document.activeElement, box);
  } finally {
    game.destroy();
    w.close();
  }
});
