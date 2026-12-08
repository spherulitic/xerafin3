// Basic Quiz blank-drill control (issue #811).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const BUTTON_BANK = path.join(__dirname, '..', 'html', 'js', 'frag.qButtonBank.js');
const BASIC_QUIZ = path.join(__dirname, '..', 'html', 'js', 'app.basicQuiz.js');

function loadButtonBank(w) {
  w.eval('function isMobile(){ return false; }');
  w.eval(fs.readFileSync(BUTTON_BANK, 'utf8') +
         '\nwindow.QButtonBank = QButtonBank;');
}

function blankButton(w, bank) {
  // The blank control sits at index 3 in the primary row on every layout.
  return w.$(bank.firstRow).find('div>button').filter(':eq(3)');
}

function question(alpha) {
  return {
    alpha: alpha,
    answers: ['RETAIN'],
    words: { RETAIN: ['', '', '', [0, 0], ''] },
    cardbox: null,
    cardboxEligible: false,
    quizid: -1,
    ephemeral: true
  };
}

function fakeFetch(w, response) {
  w.__fetchCalls = [];
  w.fetchWithAuth = function (url, options) {
    w.__fetchCalls.push({ url: url, body: JSON.parse(options.body) });
    return Promise.resolve({
      ok: true,
      json: function () { return response; }
    });
  };
}

async function runBlank(quiz, w, alpha, source) {
  return quiz.loadBlankQuestion(alpha, source);
}

// --- controls ------------------------------------------------------------

test('the blank control is enabled for a normal alphagram', function () {
  const { w } = createWindow();
  try {
    loadButtonBank(w);
    const bank = new w.QButtonBank({ pare: 'root' });
    bank.start({ alpha: 'AEINRT', quizid: 42 });

    const button = blankButton(w, bank);
    assert.strictEqual(button.prop('disabled'), false);
    assert.match(button.attr('title'), /blank \(\?\) question/);
  } finally {
    w.close();
  }
});

test('the blank control is disabled for an existing blank question', function () {
  const { w } = createWindow();
  try {
    loadButtonBank(w);
    const bank = new w.QButtonBank({ pare: 'root' });
    bank.start({ alpha: 'AAIINR?', quizid: 42 });

    const button = blankButton(w, bank);
    assert.strictEqual(button.prop('disabled'), true);
    assert.match(button.attr('title'), /already has a blank/);
  } finally {
    w.close();
  }
});

test('fifteen-letter alphagrams are enabled and longer ones are disabled', function () {
  const { w } = createWindow();
  try {
    loadButtonBank(w);
    const bank = new w.QButtonBank({ pare: 'root' });

    bank.start({ alpha: 'ABCDEFGHIJKLMNO', quizid: 42 });
    assert.strictEqual(blankButton(w, bank).prop('disabled'), false);

    bank.start({ alpha: 'ABCDEFGHIJKLMNOP', quizid: 42 });
    assert.strictEqual(blankButton(w, bank).prop('disabled'), true);
    assert.match(blankButton(w, bank).attr('title'), /longer than 15/);
  } finally {
    w.close();
  }
});

test('a no-extras response can disable the control with a reason', function () {
  const { w } = createWindow();
  try {
    loadButtonBank(w);
    const bank = new w.QButtonBank({ pare: 'root' });
    bank.start({ alpha: 'AEINRT', quizid: 42 });

    bank.disableBlank('no blank version has more answers');
    assert.strictEqual(blankButton(w, bank).prop('disabled'), true);
    assert.strictEqual(blankButton(w, bank).attr('title'),
                       'no blank version has more answers');
  } finally {
    w.close();
  }
});

// --- question loading ----------------------------------------------------

test('loadBlankQuestion asks for an ad-hoc blank and keeps eof', async function () {
  const { w } = createWindow();
  try {
    const source = new w.Question(question('AEINRT'), true, 42);
    const quiz = Object.create(w.Quiz.prototype);
    quiz.questions = [source];
    quiz.questionsLoaded = 1;
    quiz.submitStrict = true;
    quiz.quizid = 42;
    quiz.eof = false;
    fakeFetch(w, { questions: [question('AEINR?')] });

    const loaded = await runBlank(quiz, w, 'AEINRT', source);

    assert.strictEqual(w.__fetchCalls.length, 1);
    assert.strictEqual(w.__fetchCalls[0].url, 'getQuestions');
    assert.deepStrictEqual(w.__fetchCalls[0].body,
                           { isCardbox: false, alpha: 'AEINRT', blank: true });
    assert.strictEqual(loaded.alpha, 'AEINR?');
    assert.strictEqual(loaded.quizid, -1);
    assert.strictEqual(loaded.ephemeral, true);
    assert.strictEqual(quiz.questions[0], loaded);
    assert.strictEqual(quiz.eof, false);
  } finally {
    w.close();
  }
});

test('loadBlankQuestion rejects with a reason when nothing qualifies', async function () {
  const { w } = createWindow();
  try {
    const source = new w.Question(question('AEINRT'), true, 42);
    const quiz = Object.create(w.Quiz.prototype);
    quiz.questions = [source];
    quiz.questionsLoaded = 1;
    quiz.submitStrict = true;
    quiz.quizid = 42;
    fakeFetch(w, { questions: [], blank: {
      status: 'none', reason: 'no blank version of AEINRT has more answers' } });

    await assert.rejects(
      runBlank(quiz, w, 'AEINRT', source),
      function (error) {
        assert.strictEqual(error.blankUnavailable, true);
        assert.match(error.message, /more answers/);
        return true;
      });
    assert.strictEqual(quiz.questions[0], source);
  } finally {
    w.close();
  }
});

test('loadBlankQuestion ignores a source that changed while loading', async function () {
  const { w } = createWindow();
  try {
    const source = new w.Question(question('AEINRT'), true, 42);
    source.submitted = true;
    const quiz = Object.create(w.Quiz.prototype);
    quiz.questions = [source];
    quiz.questionsLoaded = 1;
    quiz.submitStrict = true;
    quiz.quizid = 42;
    fakeFetch(w, { questions: [question('AEINR?')] });

    const loaded = await runBlank(quiz, w, 'AEINRT', source);

    assert.strictEqual(loaded, null);
    assert.strictEqual(quiz.questions[0], source);
  } finally {
    w.close();
  }
});

test('createQuestion uses the quizid carried by an ad-hoc response', function () {
  const { w } = createWindow();
  try {
    const quiz = Object.create(w.Quiz.prototype);
    quiz.questions = [];
    quiz.questionsLoaded = 0;
    quiz.submitStrict = true;
    quiz.quizid = 42;

    quiz.createQuestion(question('AEINR?'));

    assert.strictEqual(quiz.questions[0].quizid, -1);
    assert.strictEqual(quiz.questions[0].ephemeral, true);
  } finally {
    w.close();
  }
});

// --- returning to the source --------------------------------------------

test('blankQuestion swaps in the drill and remembers the source', async function () {
  const { w } = createWindow();
  try {
    w.eval(fs.readFileSync(BASIC_QUIZ, 'utf8') + '\nwindow.BasicQuiz = BasicQuiz;');
    w.basicQuizUI = { update: function () {}, childUI: {} };
    const source = new w.Question(question('AEINRT'), true, 42);
    const drillQuestion = new w.Question(question('AEINR?'), true, -1);
    const basicQuiz = Object.create(w.BasicQuiz.prototype);
    basicQuiz.quiz = {
      questions: [source],
      loadBlankQuestion: function () { return Promise.resolve(drillQuestion); }
    };
    basicQuiz.blankReturn = null;
    basicQuiz.blankLoading = false;
    basicQuiz.populateUI = function () { this.populated = true; };

    basicQuiz.blankQuestion();
    await new Promise(setImmediate);

    assert.strictEqual(basicQuiz.blankReturn, source);
    assert.strictEqual(basicQuiz.populated, true);
    assert.strictEqual(basicQuiz.blankLoading, false);
  } finally {
    w.close();
  }
});

test('restoreBlankSource puts the original question back', function () {
  const { w } = createWindow();
  try {
    w.eval(fs.readFileSync(BASIC_QUIZ, 'utf8') + '\nwindow.BasicQuiz = BasicQuiz;');
    const source = { alpha: 'AEINRT' };
    const blank = { alpha: 'AEINR?' };
    const basicQuiz = Object.create(w.BasicQuiz.prototype);
    basicQuiz.quiz = { questions: [blank], questionsLoaded: 1 };
    basicQuiz.blankReturn = source;
    basicQuiz.undo = true;
    basicQuiz.populateUI = function () { this.repopulated = true; };

    assert.strictEqual(basicQuiz.restoreBlankSource(), true);
    assert.strictEqual(basicQuiz.quiz.questions[0], source);
    assert.strictEqual(basicQuiz.blankReturn, null);
    assert.strictEqual(basicQuiz.repopulated, true);
  } finally {
    w.close();
  }
});
