// Alphashark study-mode adapter (#939).
//
// Feeds the game from an existing quiz or cardbox using the normal
// getQuestions/submitQuestion flow. The adapter owns the rolling prefetch
// buffer, maps engine sharks back to Question objects, updates the shared
// AnswerArea tables, and submits each spawned question correct/wrong at most
// once. Questions that are prefetched but never played are released without
// touching progress.
var ALPHASHARK_BLANK_UNSUPPORTED_MESSAGE =
  'Blank quizzes are not supported in Alphashark at this time';

function alphasharkAdapterError(message, code) {
  var error = new Error(message || 'Request failed');
  error.code = (typeof code === 'number') ? code : 0;
  return error;
}

function AlphasharkStudyAdapter(options) {
  options = options || {};
  this.quizid = (typeof options.quizid === 'undefined' || options.quizid === null)
    ? -1 : Number(options.quizid);
  this.quizname = options.quizname || (this.quizid === -1 ? 'Cardbox' : '');
  this.isCardbox = this.quizid === -1;
  this.engine = options.engine || null;
  this.answerArea = options.answerArea || null;
  this.prefetchSize = (typeof options.prefetchSize === 'number' &&
                       isFinite(options.prefetchSize) &&
                       options.prefetchSize >= 1)
    ? Math.floor(options.prefetchSize) : 2;
  // Wave-driven callers (the scheduler) turn this off and request complete
  // waves with requestWave(); the rolling prefetch default is unchanged.
  this.autoPrefetch = options.autoPrefetch !== false;
  this._fetchImpl = (typeof options.fetch === 'function') ? options.fetch : null;
  this._setTimeout = (typeof options.setTimeout === 'function')
    ? options.setTimeout : function (fn, ms) { return setTimeout(fn, ms); };
  this._clearTimeout = (typeof options.clearTimeout === 'function')
    ? options.clearTimeout : function (id) { return clearTimeout(id); };
  this.onError = (typeof options.onError === 'function') ? options.onError : null;
  this.onExhausted = (typeof options.onExhausted === 'function')
    ? options.onExhausted : null;
  this.onUpdate = (typeof options.onUpdate === 'function') ? options.onUpdate : null;

  this.initialized = false;
  this.initializing = false;
  this.started = false;
  this.stopped = false;
  this.destroyed = false;
  this.unsupported = false;
  this.exhausted = false;
  this.gameOver = false;
  this.eof = false;
  this.lastError = null;

  this.pool = [];
  this.entries = Object.create(null);
  this.fetching = false;
  this._generation = 0;
  this._retryTimer = null;
  this._fetchPromise = null;
  this._startPromise = null;
  this._releaseTimer = null;
  this._releaseInFlight = false;
  this._pendingRelease = [];
  this._releasePromise = null;
}

AlphasharkStudyAdapter.prototype = {
  constructor: AlphasharkStudyAdapter,

  setEngine: function (engine) {
    this.engine = engine;
  },

  start: function () {
    if (this.started) { return this._startPromise || Promise.resolve(); }
    this.started = true;
    this.stopped = false;
    this._generation += 1;
    this._startPromise = this._initAndPrefetch();
    return this._startPromise;
  },

  getPool: function () {
    return this.pool.slice();
  },

  isExhausted: function () {
    return this.exhausted;
  },

  isUnsupported: function () {
    return this.unsupported;
  },

  // Return the prefetched questions currently eligible for the scheduler.
  availableQuestions: function () {
    return this.pool.slice();
  },

  // Wave-mode fetch: top the pool up to `count` in a single locked request and
  // return the available questions. Used with autoPrefetch:false so adjacent
  // waves do not mix in the pool.
  requestWave: function (count) {
    var self = this;
    count = Math.floor(Number(count));
    if (!isFinite(count) || count < 0) { count = 0; }

    function alreadyDone() {
      return self.stopped || self.destroyed || self.unsupported ||
             self.gameOver || self.exhausted || !self.initialized;
    }

    function run() {
      if (alreadyDone()) {
        self._checkExhausted();
        self._notify();
        return self.pool.slice();
      }
      if (self.fetching) {
        var pending = self._fetchPromise || Promise.resolve();
        return pending.then(function () { return self.requestWave(count); });
      }
      if (self.eof || self.pool.length >= count) {
        self._checkExhausted();
        self._notify();
        return self.pool.slice();
      }

      var generation = self._generation;
      var missing = count - self.pool.length;
      self.fetching = true;
      self._fetchPromise = (async function () {
        var failure = null;
        try {
          await self._requestQuestionBatch(missing, generation);
        }
        catch (error) {
          failure = error;
        }
        self.fetching = false;
        self._fetchPromise = null;
        if (failure) {
          if (!self._stale(generation)) {
            self._handleFetchError('getQuestions', failure);
          }
          throw failure;
        }
        self._checkExhausted();
        self._notify();
      })();
      return self._fetchPromise.then(function () { return self.pool.slice(); });
    }

    return Promise.resolve().then(run);
  },

  // Spawn a prefetched question as a shark. The question leaves the pool only
  // when the engine accepts it, so rejected spawns never lose a question.
  spawnShark: function (questionOrAlpha, options) {
    options = options || {};
    if (this.stopped || this.destroyed || this.unsupported || this.gameOver) {
      return { ok: false, reason: 'stopped', events: [] };
    }
    if (!this.engine) { return { ok: false, reason: 'no-engine', events: [] }; }

    var index = -1;
    for (var i = 0; i < this.pool.length; i++) {
      if (this.pool[i] === questionOrAlpha ||
          this.pool[i].alpha === questionOrAlpha) {
        index = i;
        break;
      }
    }
    if (index === -1) {
      return { ok: false, reason: 'not-in-pool', events: [] };
    }

    var question = this.pool[index];
    var result = this.engine.spawnShark({
      questionId: question.alpha,
      alpha: question.alpha,
      displayAlpha: question.displayAlpha || question.alpha,
      answers: question.answers.slice(),
      lane: options.lane,
      travelMs: options.travelMs
    });
    var events = this.engine.drainEvents();
    if (!result.ok) {
      if (result.reason === 'invalid-shark') {
        this.pool.splice(index, 1);
        this._releaseAlphas([question.alpha]);
        this._notify();
      }
      return { ok: false, reason: result.reason, events: events };
    }

    this.pool.splice(index, 1);
    this.entries[result.sharkId] = {
      sharkId: result.sharkId,
      question: question,
      state: 'active'
    };
    if (this.answerArea && typeof this.answerArea.setupWord === 'function') {
      this.answerArea.setupWord(question);
    }
    if (this.autoPrefetch) { this._fillPool(); }
    this._notify();
    return {
      ok: true,
      sharkId: result.sharkId,
      question: question,
      events: events
    };
  },

  // Route a typed word through the engine, apply study side effects, and give
  // the session back both the engine result and its drained events.
  submitWord: function (rawWord) {
    if (!this.engine || this.stopped || this.destroyed ||
        this.unsupported || this.gameOver) {
      return {
        result: {
          accepted: false,
          reason: 'not-running',
          word: alphasharkNormalizeWord
            ? alphasharkNormalizeWord(rawWord) : String(rawWord || '').trim().toUpperCase()
        },
        events: []
      };
    }

    var result = this.engine.submitWord(rawWord);
    var events = this.engine.drainEvents();
    if (result.accepted) {
      var entry = this.entries[result.sharkId];
      if (entry && entry.state === 'active') {
        this._acceptWord(entry, result);
      }
    }
    else if (result.reason === 'wrong-answer') {
      var wrongEntry = this.entries[result.sharkId];
      if (wrongEntry && wrongEntry.state === 'active' && wrongEntry.question) {
        wrongEntry.question.wrongGuess = true;
        if (this.answerArea &&
            typeof this.answerArea.recordWrongAnswer === 'function') {
          this.answerArea.recordWrongAnswer(wrongEntry.question, result.word);
        }
      }
    }
    if (this.engine.status === 'game-over') {
      this._handleGameOver();
    }
    else {
      this._checkExhausted();
    }
    this._notify();
    return { result: result, events: events };
  },

  // Advance the engine and apply miss/game-over side effects.
  tick: function (deltaMs) {
    if (!this.engine || this.stopped || this.destroyed ||
        this.unsupported || this.gameOver) {
      return [];
    }
    this.engine.tick(deltaMs);
    var events = this.engine.drainEvents();
    var gameOver = false;
    for (var i = 0; i < events.length; i++) {
      var event = events[i];
      if (event.type === 'shark-missed') {
        var entry = this.entries[event.sharkId];
        if (entry && entry.state === 'active') {
          this._missEntry(entry);
        }
      }
      else if (event.type === 'game-over') {
        gameOver = true;
      }
    }
    if (gameOver) {
      this._handleGameOver();
    }
    else {
      this._checkExhausted();
    }
    this._notify();
    return events;
  },

  // Stop play (End, game over, restart, or panel close). Unresolved and
  // prefetched questions are unlocked on the server; already submitted
  // questions are left alone.
  stop: function () {
    if (this.stopped) { return this._releasePromise || Promise.resolve(); }
    this.stopped = true;
    this._generation += 1;
    this._cancelRetry();
    this._releaseUnresolved();
    this._notify();
    return this._releasePromise || Promise.resolve();
  },

  destroy: function () {
    if (this.destroyed) { return; }
    if (!this.stopped) { this.stop(); }
    this.destroyed = true;
    if (this._releaseTimer) {
      this._clearTimeout(this._releaseTimer);
      this._releaseTimer = null;
    }
    this._pendingRelease = [];
    this._notify();
  },

  _fetch: function (url, options) {
    if (this._fetchImpl) { return this._fetchImpl(url, options); }
    return fetchWithAuth(url, options);
  },

  async _requestJson(url, options) {
    var response;
    try {
      response = await this._fetch(url, options);
    }
    catch (error) {
      throw alphasharkAdapterError(
        error && error.message ? error.message : 'Network error', 0);
    }
    if (!response || !response.ok) {
      var status = (response && typeof response.status === 'number')
        ? response.status : 0;
      throw alphasharkAdapterError(status ? 'HTTP ' + status : 'Network error', status);
    }
    try {
      return await response.json();
    }
    catch (error) {
      throw alphasharkAdapterError(
        error && error.message ? error.message : 'Invalid response', 0);
    }
  },

  async _initAndPrefetch() {
    if (this.destroyed || this.stopped || this.unsupported) { return; }
    if (!this.initialized) {
      if (this.initializing) { return; }
      this.initializing = true;
      var initGeneration = this._generation;
      try {
        var body = {
          cardbox: (typeof localStorage !== 'undefined')
            ? localStorage.cardboxCurrent : undefined,
          isCardbox: this.isCardbox,
          quizid: this.isCardbox ? -1 : this.quizid
        };
        var data = await this._requestJson('newQuiz', {
          method: 'POST',
          body: JSON.stringify(body)
        });
        this.initializing = false;
        if (this._stale(initGeneration)) { return; }
        this.initialized = true;
        if (data && data.quizName) { this.quizname = data.quizName; }
        if (typeof gUpdateCardboxScores === 'function') {
          gUpdateCardboxScores(data, 0);
        }
        this._clearError('newQuiz');
        this._notify();
      }
      catch (error) {
        this.initializing = false;
        if (this._stale(initGeneration)) { return; }
        this._handleFetchError('newQuiz', error);
        return;
      }
    }
    if (this.autoPrefetch) { await this._fillPool(); }
  },

  _fillPool: function () {
    var self = this;
    if (!self.autoPrefetch) { return Promise.resolve(); }
    if (self.fetching) { return self._fetchPromise || Promise.resolve(); }
    if (self.stopped || self.destroyed || self.unsupported || self.exhausted ||
        self.gameOver || !self.initialized) {
      return Promise.resolve();
    }
    if (self.eof || self.pool.length >= self.prefetchSize) {
      self._checkExhausted();
      return Promise.resolve();
    }

    self.fetching = true;
    var generation = self._generation;

    async function fill() {
      while (!self._stale(generation) && self.initialized &&
             !self.exhausted && !self.gameOver) {
        if (self.eof || self.pool.length >= self.prefetchSize) { break; }
        var added;
        try {
          added = await self._requestQuestionBatch(1, generation);
        }
        catch (error) {
          if (self._stale(generation)) { return; }
          self._handleFetchError('getQuestions', error);
          return;
        }
        if (added === null) { return; }
        if (added.length === 0) { break; }
      }
    }

    self._fetchPromise = fill().then(function () {
      self.fetching = false;
      self._fetchPromise = null;
      self._checkExhausted();
      self._notify();
    }, function (error) {
      self.fetching = false;
      self._fetchPromise = null;
      if (!self._stale(generation)) {
        self._handleFetchError('getQuestions', error);
      }
    });
    return self._fetchPromise;
  },

  _stale: function (generation) {
    return this.stopped || this.destroyed || this.unsupported ||
           this._generation !== generation;
  },

  async _requestQuestionBatch(numQuestions, generation) {
    var payload = {
      numQuestions: numQuestions,
      quizid: this.quizid,
      isCardbox: this.isCardbox,
      lock: true
    };
    if (typeof localStorage !== 'undefined' &&
        typeof getBool === 'function' &&
        getBool(localStorage.cardboxRescheduled)) {
      payload.rescheduled = true;
    }
    var requestedCardbox;
    if (this.isCardbox && typeof localStorage !== 'undefined' &&
        typeof getBool === 'function' &&
        getBool(localStorage.cardboxSent)) {
      requestedCardbox = localStorage.cardboxCurrent;
      payload.cardbox = requestedCardbox;
    }

    var responseData = await this._requestJson('getQuestions', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (this._stale(generation)) {
      this._releaseResponseAlphas(responseData);
      return null;
    }

    this._clearError('getQuestions');
    var payloads = (responseData && Array.isArray(responseData.questions))
      ? responseData.questions : [];
    if (responseData && typeof responseData.eof !== 'undefined') {
      if (!this.isCardbox) { this.eof = !!responseData.eof; }
      if (this.eof && typeof overview !== 'undefined' && overview &&
          typeof overview.fetchData === 'function') {
        try { overview.fetchData(); } catch (e) { /* non-fatal UI refresh */ }
      }
    }
    if (payloads.length === 0) {
      if (!this.isCardbox) { this.eof = true; }
      return [];
    }

    var hasBlank = false;
    for (var b = 0; b < payloads.length; b++) {
      if (payloads[b] && typeof payloads[b].alpha === 'string' &&
          payloads[b].alpha.charAt(payloads[b].alpha.length - 1) === '?') {
        hasBlank = true;
        break;
      }
    }
    if (hasBlank) {
      this._abortUnsupported(payloads.map(function (p) { return p.alpha; }));
      return null;
    }

    var questions = [];
    for (var i = 0; i < payloads.length; i++) {
      var data = payloads[i];
      var quizid = (typeof data.quizid === 'undefined') ? this.quizid : data.quizid;
      var question = new Question(data, false, quizid);
      this._attachQuestion(question);
      questions.push(question);
    }

    if (this.isCardbox && questions.length > 0) {
      this._syncCardboxSelection(requestedCardbox, questions);
    }
    for (var q = 0; q < questions.length; q++) {
      this.pool.push(questions[q]);
    }
    return questions;
  },

  _releaseResponseAlphas: function (responseData) {
    var alphas = [];
    if (responseData && Array.isArray(responseData.questions)) {
      for (var i = 0; i < responseData.questions.length; i++) {
        if (responseData.questions[i] && responseData.questions[i].alpha) {
          alphas.push(responseData.questions[i].alpha);
        }
      }
    }
    if (alphas.length) { this._releaseAlphas(alphas); }
  },

  _syncCardboxSelection: function (requestedCardbox, questions) {
    if (typeof localStorage === 'undefined' || typeof getBool !== 'function') {
      return;
    }
    var last = questions[questions.length - 1];
    var lastCardbox = last ? last.cardbox : null;
    if (typeof requestedCardbox === 'undefined') {
      if (!getBool(localStorage.cardboxSent) &&
          Number(localStorage.cardboxCurrent) !== Number(lastCardbox)) {
        localStorage.cardboxCurrent = lastCardbox;
        if (typeof cardboxHighlightAction === 'function' &&
            typeof $ !== 'undefined' && $('#pan_4').length > 0) {
          cardboxHighlightAction(lastCardbox, false);
          if (typeof showCardboxStats === 'function') { showCardboxStats(); }
        }
      }
    }
    else if (Number(requestedCardbox) !== Number(lastCardbox)) {
      localStorage.cardboxSent = 'false';
      localStorage.cardboxCurrent = lastCardbox;
      if (typeof cardboxHighlightAction === 'function' &&
          typeof $ !== 'undefined' && $('#pan_4').length > 0) {
        cardboxHighlightAction(lastCardbox, false);
        if (typeof showCardboxStats === 'function') { showCardboxStats(); }
      }
    }
  },

  _abortUnsupported: function (fetchedAlphas) {
    if (this.unsupported) { return; }
    this.unsupported = true;
    this._generation += 1;
    this._cancelRetry();
    var alphas = (fetchedAlphas || []).slice();
    for (var i = 0; i < this.pool.length; i++) {
      alphas.push(this.pool[i].alpha);
    }
    this.pool = [];
    for (var id in this.entries) {
      var entry = this.entries[id];
      if (entry.state === 'active') {
        alphas.push(entry.question.alpha);
        entry.state = 'released';
      }
    }
    var error = {
      source: 'getQuestions',
      code: 'unsupported-blank',
      message: ALPHASHARK_BLANK_UNSUPPORTED_MESSAGE
    };
    this.lastError = error;
    if (alphas.length) { this._releaseAlphas(alphas); }
    if (this.onError) {
      try { this.onError(error); } catch (e) { /* listener errors are isolated */ }
    }
    this._notify();
  },

  _attachQuestion: function (question) {
    var self = this;
    question.onSubmitError = function (code, error, correct) {
      var numericCode = Number(code) || 0;
      self._setError({
        source: 'submit',
        code: numericCode,
        message: (error && error.message) ? error.message : ('HTTP ' + numericCode),
        correct: correct,
        alpha: question.alpha
      });
    };
    question.onSubmitSuccess = function (correct) {
      if (self.lastError && self.lastError.source === 'submit' &&
          self.lastError.alpha === question.alpha) {
        self.lastError = null;
        self._notify();
      }
    };
  },

  _acceptWord: function (entry, result) {
    var question = entry.question;
    var outcome = question.submitAnswer(result.word);
    if (outcome !== 1) {
      // The engine already accepted the word; this should only happen for a
      // malformed server payload. Do not submit duplicate progress.
      return;
    }
    if (this.answerArea && typeof this.answerArea.displayWord === 'function') {
      this.answerArea.displayWord(question, [result.word], 'CURRENT');
    }
    if (result.solved || question.unanswered.length === 0) {
      this._resolveSubmission(entry, true);
    }
  },

  _missEntry: function (entry) {
    this._resolveSubmission(entry, false);
    if (this.answerArea && typeof this.answerArea.displayWord === 'function') {
      this.answerArea.displayWord(entry.question, entry.question.answers.slice(), 'WRONG');
    }
  },

  _resolveSubmission: function (entry, correct) {
    if (entry.state !== 'active') { return false; }
    entry.state = correct ? 'correct' : 'wrong';
    var question = entry.question;
    if (!question.submitted) {
      if (correct) { question.markCorrect(); }
      else { question.markWrong(); }
    }
    return true;
  },

  _handleGameOver: function () {
    this.gameOver = true;
    this._generation += 1;
    this._cancelRetry();
    this._releaseUnresolved();
    this.stopped = true;
  },

  _checkExhausted: function () {
    if (this.exhausted || this.isCardbox || !this.started || !this.eof ||
        this.fetching || this.stopped || this.destroyed || this.unsupported ||
        this.gameOver) {
      return;
    }
    if (this.pool.length > 0) { return; }
    for (var id in this.entries) {
      if (this.entries[id].state === 'active') { return; }
    }
    this.exhausted = true;
    this._notify();
    if (this.onExhausted) {
      try { this.onExhausted(); } catch (e) { /* listener errors are isolated */ }
    }
  },

  _unresolvedAlphas: function () {
    var alphas = [];
    var seen = Object.create(null);
    function add(alpha) {
      if (alpha && !seen[alpha]) {
        seen[alpha] = true;
        alphas.push(alpha);
      }
    }
    for (var i = 0; i < this.pool.length; i++) { add(this.pool[i].alpha); }
    for (var id in this.entries) {
      var entry = this.entries[id];
      if (entry.state === 'active') { add(entry.question.alpha); }
    }
    return alphas;
  },

  _releaseUnresolved: function () {
    var alphas = this._unresolvedAlphas();
    this.pool = [];
    for (var id in this.entries) {
      if (this.entries[id].state === 'active') {
        this.entries[id].state = 'released';
      }
    }
    if (alphas.length) { this._releaseAlphas(alphas); }
  },

  _releaseAlphas: function (alphas) {
    if (!alphas || alphas.length === 0) { return Promise.resolve(); }
    for (var i = 0; i < alphas.length; i++) {
      var alpha = alphas[i];
      if (alpha && this._pendingRelease.indexOf(alpha) === -1) {
        this._pendingRelease.push(alpha);
      }
    }
    return this._flushRelease();
  },

  _flushRelease: function () {
    if (this._releaseInFlight) {
      return this._releasePromise || Promise.resolve();
    }
    if (this._pendingRelease.length === 0) { return Promise.resolve(); }

    var batch = this._pendingRelease.slice();
    this._pendingRelease = [];
    this._releaseInFlight = true;
    var self = this;
    var body = {
      numQuestions: 0,
      isCardbox: this.isCardbox,
      quizid: this.isCardbox ? -1 : this.quizid,
      releaseAlphas: batch
    };
    this._releasePromise = this._requestJson('getQuestions', {
      method: 'POST',
      body: JSON.stringify(body)
    }).then(function () {
      self._releaseInFlight = false;
      self._releasePromise = null;
      self._clearError('release');
      if (self._pendingRelease.length) { return self._flushRelease(); }
    }).catch(function (error) {
      self._releaseInFlight = false;
      self._releasePromise = null;
      for (var i = 0; i < batch.length; i++) {
        if (self._pendingRelease.indexOf(batch[i]) === -1) {
          self._pendingRelease.push(batch[i]);
        }
      }
      var code = Number(error && (typeof error.code === 'number'
        ? error.code : error.status)) || 0;
      self._setError({
        source: 'release',
        code: code,
        message: (error && error.message) ? error.message : ('HTTP ' + code)
      });
      if (!self.destroyed && !self._releaseTimer) {
        var delay = code === 0 ? 3000 : 10000;
        self._releaseTimer = self._setTimeout(function () {
          self._releaseTimer = null;
          if (self.destroyed) { return; }
          self._flushRelease();
        }, delay);
      }
    });
    return this._releasePromise;
  },

  _handleFetchError: function (source, error) {
    var code = Number(error && (typeof error.code === 'number'
      ? error.code : error.status)) || 0;
    this._setError({
      source: source,
      code: code,
      message: (error && error.message) ? error.message : ('HTTP ' + code)
    });
    if (this.stopped || this.destroyed || this.unsupported || this._retryTimer) {
      return;
    }
    // Wave mode retries getQuestions through the scheduler/session instead of
    // silently refilling a pool, but initialization failures still retry.
    if (!this.autoPrefetch && source === 'getQuestions') { return; }
    var delay = code === 0 ? 3000 : 10000;
    var self = this;
    this._retryTimer = this._setTimeout(function () {
      self._retryTimer = null;
      if (self.stopped || self.destroyed || self.unsupported) { return; }
      if (!self.initialized) { self._initAndPrefetch(); }
      else if (self.autoPrefetch) { self._fillPool(); }
    }, delay);
  },

  _cancelRetry: function () {
    if (this._retryTimer) {
      this._clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
  },

  _setError: function (error) {
    this.lastError = error;
    if (this.onError) {
      try { this.onError(error); } catch (e) { /* listener errors are isolated */ }
    }
    this._notify();
  },

  _clearError: function (source) {
    if (this.lastError && this.lastError.source === source) {
      this.lastError = null;
      this._notify();
    }
  },

  _notify: function () {
    if (this.onUpdate) {
      try { this.onUpdate(this); } catch (e) { /* listener errors are isolated */ }
    }
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    AlphasharkStudyAdapter: AlphasharkStudyAdapter,
    ALPHASHARK_BLANK_UNSUPPORTED_MESSAGE: ALPHASHARK_BLANK_UNSUPPORTED_MESSAGE
  };
}
