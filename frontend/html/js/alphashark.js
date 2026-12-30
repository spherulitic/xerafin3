// Alphashark game shell and playable session (#937, #942).
//
// The shell owns the panel, start screen, shared AnswerArea mount, renderer
// hook, and teardown. The session wires the rules engine, study adapter,
// wave scheduler, shared input/buttons, feedback, audio hooks, and restart /
// pause / game-over lifecycle into one playable loop.
var alphashark;

function alphasharkDefaultQuizInfo() {
  var overview = (typeof xerafin !== 'undefined' && xerafin.storage &&
                  xerafin.storage.data && xerafin.storage.data.overview) || {};
  return {
    quizid: (typeof overview.currentQuiz !== 'undefined' && overview.currentQuiz !== null)
      ? overview.currentQuiz : -1,
    quizname: overview.currentQuizName || 'Cardbox'
  };
}

function normalizeAlphasharkQuizInfo(quizinfo) {
  if (!quizinfo || typeof quizinfo.quizid === 'undefined' || quizinfo.quizid === null) {
    return alphasharkDefaultQuizInfo();
  }
  return {
    quizid: quizinfo.quizid,
    quizname: quizinfo.quizname || 'Cardbox'
  };
}

function alphasharkStateInProgress(state) {
  return state === 'loading' || state === 'active' ||
         state === 'paused' || state === 'loading-wave' ||
         state === 'wave-splash' || state === 'dying' ||
         state === 'bite' || state === 'bite-splash';
}

function alphasharkStateTerminal(state) {
  return state === 'game-over' || state === 'ended' || state === 'complete';
}

function Alphashark(quizinfo) {
  var info = normalizeAlphasharkQuizInfo(quizinfo);
  this.panelSuffix = '1_h';
  this.targetDiv = 'content_pan_1_h';
  this.quizid = info.quizid;
  this.quizname = info.quizname;
  this.state = 'ready';
  this.completionReason = null;
  this.destroyed = false;
  this.answerArea = new AnswerArea(this);
  this.wrapper = null;
  this.stage = null;
  this.startOverlay = null;
  this.waveBanner = null;
  this.muteButton = null;
  this.renderer = null;
  this.engine = null;
  this.adapter = null;
  this.scheduler = null;
  this._generation = 0;
  this._pendingStop = Promise.resolve();
  this._flashTimer = null;
  this._waveBannerTimer = null;
  this._boundDocumentKeydown = null;
  this._sounds = null;
  this._laserToggle = 0;
  this._dyingElapsedMs = 0;
  this._biteElapsedMs = 0;
  this._gameOverAnimationMs = 950;
  this._biteSplashDelayMs = 500;
  this._pendingMissed = [];
  this.lastError = null;
}

Alphashark.prototype = {
  constructor: Alphashark,

  generateDOM: function () {
    var content = document.getElementById(this.targetDiv);
    if (!content) { return false; }
    var self = this;

    var wrapper = document.createElement('div');
    wrapper.id = 'alphasharkWrapper';
    wrapper.className = 'quizContentDark invWrapper alphasharkWrapper';
    content.appendChild(wrapper);

    var stage = document.createElement('div');
    stage.id = 'alphasharkStage';
    stage.className = 'alphasharkStage';
    wrapper.appendChild(stage);

    var canvas = document.createElement('canvas');
    canvas.id = 'alphasharkCanvas';
    canvas.className = 'alphasharkCanvas';
    canvas.setAttribute('aria-hidden', 'true');
    stage.appendChild(canvas);

    var startOverlay = document.createElement('div');
    startOverlay.id = 'alphasharkStartOverlay';
    startOverlay.className = 'alphasharkStartOverlay';
    stage.appendChild(startOverlay);

    var waveBanner = document.createElement('div');
    waveBanner.id = 'alphasharkWaveBanner';
    waveBanner.className = 'alphasharkWaveBanner';
    waveBanner.hidden = true;
    stage.appendChild(waveBanner);

    var muteButton = document.createElement('button');
    muteButton.type = 'button';
    muteButton.id = 'alphasharkMuteButton';
    muteButton.className = 'alphasharkMuteButton';
    stage.appendChild(muteButton);

    this.wrapper = wrapper;
    this.stage = stage;
    this.startOverlay = startOverlay;
    this.waveBanner = waveBanner;
    this.muteButton = muteButton;
    this._refreshMuteButton();

    if (typeof AlphasharkRenderer === 'function') {
      this.renderer = new AlphasharkRenderer(canvas, {
        container: stage,
        getSnapshot: function () { return self.getRenderSnapshot(); },
        onResize: function () { self._onRendererResize(); }
      });
      this.renderer.setFrameHook(function (dt, now) { self.onFrame(dt, now); });
      this.renderer.start();
    }

    // gCreateElemArray resolves the parent by global name, matching the other
    // AnswerArea users.
    window.alphasharkWrapper = wrapper;
    this.answerArea.addDOM('alphasharkWrapper');
    this._bindSessionUi();
    this.enterReadyState('Press Enter to begin.');
    return true;
  },

  _bindSessionUi: function () {
    var self = this;
    $('#leftButton').off('click.alphashark').on('click.alphashark', function (e) {
      if (e) { e.preventDefault(); }
      self.onPauseButton();
    });
    $('#rightButton').off('click.alphashark').on('click.alphashark', function (e) {
      if (e) { e.preventDefault(); }
      self.onEndButton();
    });
    $('#answerBox').off('keydown.alphashark').on('keydown.alphashark', function (e) {
      self.onAnswerKeydown(e);
    });
    $('#alphasharkMuteButton').off('click.alphashark').on('click.alphashark', function (e) {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      self.toggleSound();
    });
    if (this.stage) {
      this.stage.addEventListener('click', function () { self._handleStageClick(); });
    }
    if (this.startOverlay) {
      this.startOverlay.addEventListener('click', function (e) {
        if (e && e.target && e.target.id === 'alphasharkStartButton') { return; }
        if (self.state === 'ready' || self.state === 'error') { self.startGame(); }
      });
    }
    this._boundDocumentKeydown = function (e) { self.onDocumentKeydown(e); };
    document.addEventListener('keydown', this._boundDocumentKeydown);
  },

  renderStartScreen: function (statusText, options) {
    options = options || {};
    var host = this.startOverlay || this.stage;
    if (!host) { return; }
    host.innerHTML = '';
    var self = this;

    var card = document.createElement('div');
    card.className = 'alphasharkStart';

    var title = document.createElement('h3');
    title.textContent = 'Alphashark';
    card.appendChild(title);

    var blurb = document.createElement('p');
    blurb.textContent = 'Type every solution for each alphagram to zap its shark.';
    card.appendChild(blurb);

    var quizRow = document.createElement('p');
    quizRow.className = 'alphasharkQuizName';
    quizRow.appendChild(document.createTextNode('Game: '));
    var quizName = document.createElement('strong');
    quizName.id = 'alphasharkQuizName';
    quizName.textContent = this.quizname;
    quizRow.appendChild(quizName);
    card.appendChild(quizRow);

    var status = document.createElement('p');
    status.className = 'alphasharkStatus';
    status.id = 'alphasharkStartStatus';
    status.textContent = statusText || 'Press Enter to begin.';
    card.appendChild(status);

    var button = document.createElement('button');
    button.type = 'button';
    button.id = 'alphasharkStartButton';
    button.className = 'btn btn-default alphasharkStartButton';
    button.textContent = options.buttonText || 'Start';
    button.disabled = !!options.disabled;
    button.onclick = function (e) {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      if (self.state === 'ready' || self.state === 'error') { self.startGame(); }
    };
    card.appendChild(button);

    host.appendChild(card);
  },

  _onRendererResize: function () {
    if (this.destroyed) { return; }
    if (this.state === 'active' || this.state === 'ready' || this.state === 'error') {
      this._focusAnswerBox();
    }
  },

  _handleStageClick: function () {
    if (this.state === 'active' || this.state === 'ready' || this.state === 'error') {
      this._focusAnswerBox();
    }
  },

  _clearAnswerBoxFlash: function () {
    if (this._flashTimer) {
      clearTimeout(this._flashTimer);
      this._flashTimer = null;
    }
    var $box = $('#answerBox');
    if ($box && $box.length) {
      $box.removeClass('flashCorrect flashWrong flashDuplicate flashTypo');
    }
  },

  _flashAnswerBox: function (className) {
    this._clearAnswerBoxFlash();
    if (!className) { return; }
    var $box = $('#answerBox');
    if (!$box || !$box.length) { return; }
    $box.addClass(className);
    var self = this;
    this._flashTimer = setTimeout(function () {
      self._flashTimer = null;
      $('#answerBox').removeClass(className);
    }, 280);
  },

  _hideWaveBanner: function () {
    if (this._waveBannerTimer) {
      clearTimeout(this._waveBannerTimer);
      this._waveBannerTimer = null;
    }
    if (this.waveBanner) { this.waveBanner.hidden = true; }
  },

  _showWaveBanner: function (waveNumber) {
    if (!this.waveBanner) { return; }
    this._hideWaveBanner();
    this.waveBanner.textContent = 'Wave ' + waveNumber;
    this.waveBanner.hidden = false;
    var self = this;
    this._waveBannerTimer = setTimeout(function () {
      self._waveBannerTimer = null;
      if (self.waveBanner) { self.waveBanner.hidden = true; }
    }, 1200);
  },

  _stopAnswerAreaTimer: function () {
    if (this.answerArea && typeof this.answerArea.clearAnswersTimer !== 'undefined' &&
        this.answerArea.clearAnswersTimer !== -1) {
      clearTimeout(this.answerArea.clearAnswersTimer);
      this.answerArea.clearAnswersTimer = -1;
    }
  },

  _setInputEnabled: function (enabled, placeholder) {
    var box = document.getElementById('answerBox');
    if (!box) { return; }
    box.disabled = !enabled;
    if (typeof placeholder === 'string') { box.placeholder = placeholder; }
    if (!enabled) {
      box.value = '';
      if (document.activeElement === box) { try { box.blur(); } catch (e) {} }
    }
  },

  _setButtons: function (leftText, rightText, leftEnabled, rightEnabled) {
    if (this.answerArea && typeof this.answerArea.setButtonText === 'function') {
      this.answerArea.setButtonText(leftText, rightText);
    }
    $('#leftButton').prop('disabled', !leftEnabled);
    $('#rightButton').prop('disabled', !rightEnabled);
  },

  _focusAnswerBox: function () {
    var box = document.getElementById('answerBox');
    if (box && !box.disabled) {
      try { box.focus(); } catch (e) {}
    }
  },

  focus: function () {
    if (this.destroyed) { return; }
    this._refreshMuteButton();
    this._focusAnswerBox();
  },

  _disposeGameObjects: function () {
    var oldAdapter = this.adapter;
    if (oldAdapter && !oldAdapter.destroyed) {
      var release;
      try { release = oldAdapter.stop(); }
      catch (e) { release = Promise.resolve(); }
      this._pendingStop = Promise.resolve(release).catch(function () {}).then(function () {
        try { oldAdapter.destroy(); } catch (e) {}
      });
    }
    this.engine = null;
    this.adapter = null;
    this.scheduler = null;
    this._pendingMissed = [];
  },

  _isCurrent: function (token) {
    return !this.destroyed && token === this._generation;
  },

  _onAdapterError: function (error, token) {
    if (!this._isCurrent(token)) { return; }
    this.lastError = error || null;
  },

  enterReadyState: function (message) {
    if (this.destroyed) { return; }
    this._generation += 1;
    this._disposeGameObjects();
    this.state = 'ready';
    this.completionReason = null;
    this.lastError = null;
    this._hideWaveBanner();
    this._setInputEnabled(true, 'Press Enter to begin');
    this._setButtons('Pause', 'End', false, false);
    this.renderStartScreen(message || 'Press Enter to begin.', {
      buttonText: 'Start', disabled: false
    });
    if (this.startOverlay) { this.startOverlay.hidden = false; }
    this._focusAnswerBox();
  },

  _enterError: function (message) {
    if (this.destroyed) { return; }
    this._generation += 1;
    this.state = 'error';
    this.completionReason = null;
    this._disposeGameObjects();
    this._hideWaveBanner();
    this._clearAnswerBoxFlash();
    this._setInputEnabled(true, 'Press Enter to retry');
    this._setButtons('Pause', 'Retry', false, true);
    this.renderStartScreen(message || 'Could not load Alphashark. Press Enter to retry.', {
      buttonText: 'Retry', disabled: false
    });
    if (this.startOverlay) { this.startOverlay.hidden = false; }
    this._focusAnswerBox();
  },

  startGame: function () {
    var self = this;
    if (this.destroyed) { return Promise.resolve(); }
    if (alphasharkStateInProgress(this.state)) { return Promise.resolve(); }

    this._generation += 1;
    var token = this._generation;
    this.state = 'loading';
    this.completionReason = null;
    this.lastError = null;
    this._refreshMuteButton();
    this._hideWaveBanner();
    this._setInputEnabled(false, 'Loading...');
    this._setButtons('Pause', 'End', false, false);
    this.renderStartScreen('Loading questions...', {
      buttonText: 'Loading...', disabled: true
    });
    if (this.startOverlay) { this.startOverlay.hidden = false; }
    if (this.renderer) { this.renderer.setPreviewSnapshot(null); }

    var previous = this._pendingStop || Promise.resolve();
    return Promise.resolve(previous).catch(function () {}).then(function () {
      if (!self._isCurrent(token)) { return; }
      self._disposeGameObjects();
      if (typeof AlphasharkEngine !== 'function' ||
          typeof AlphasharkStudyAdapter !== 'function' ||
          typeof AlphasharkScheduler !== 'function') {
        self._enterError('Alphashark could not load its game modules.');
        return;
      }

      var engine = new AlphasharkEngine({});
      self.engine = engine;
      var adapter = new AlphasharkStudyAdapter({
        quizid: self.quizid,
        quizname: self.quizname,
        engine: engine,
        answerArea: self.answerArea,
        autoPrefetch: false,
        onError: function (error) { self._onAdapterError(error, token); }
      });
      self.adapter = adapter;

      return Promise.resolve(adapter.start()).then(function () {
        if (!self._isCurrent(token)) { return; }
        if (adapter.unsupported) {
          var unsupported = (adapter.lastError && adapter.lastError.message)
            ? adapter.lastError.message
            : 'This quiz type is not supported in Alphashark.';
          self._enterError(unsupported);
          return;
        }
        if (!adapter.initialized) {
          self._enterError('Could not load quiz questions. Press Enter to retry.');
          return;
        }
        var schedulerOptions = { engine: engine, adapter: adapter };
        if (typeof getAlphasharkSchedulerConfig === 'function') {
          schedulerOptions.config = getAlphasharkSchedulerConfig();
        }
        var scheduler = new AlphasharkScheduler(schedulerOptions);
        self.scheduler = scheduler;
        return Promise.resolve(scheduler.beginNextWave()).then(function (loaded) {
          if (!self._isCurrent(token)) { return; }
          if (!loaded.ok) {
            self._enterError('Could not load the first wave. Press Enter to retry.');
            return;
          }
          if (loaded.done) {
            self._finishGame('complete', scheduler.completionReason || 'exhausted');
            return;
          }
          if (!loaded.started) {
            self._enterError('No questions available. Press Enter to retry.');
            return;
          }
          engine.start();
          self._beginActiveWave(loaded.wave);
        });
      });
    }).catch(function (error) {
      if (!self._isCurrent(token)) { return; }
      self.lastError = error || null;
      self._enterError('Could not start Alphashark. Press Enter to retry.');
    });
  },

  _beginActiveWave: function (waveNumber) {
    if (this.destroyed) { return; }
    this.state = 'active';
    this.lastError = null;
    if (this.startOverlay) { this.startOverlay.hidden = true; }
    this._clearAnswerBoxFlash();
    this._setInputEnabled(true, 'Type a solution');
    this._setButtons('Pause', 'End', true, true);
    var box = document.getElementById('answerBox');
    if (box) { box.value = ''; }
    this._showWaveBanner(waveNumber);
    this._focusAnswerBox();
  },

  _renderWaveSplash: function (completedWave, nextWave) {
    var host = this.startOverlay || this.stage;
    if (!host) { return; }
    var self = this;
    host.innerHTML = '';

    var card = document.createElement('div');
    card.className = 'alphasharkStart alphasharkWaveSplash';

    var title = document.createElement('h3');
    title.textContent = 'Wave ' + completedWave + ' Complete';
    card.appendChild(title);

    var next = document.createElement('p');
    next.className = 'alphasharkQuizName';
    next.textContent = 'Next up: Wave ' + nextWave;
    card.appendChild(next);

    var score = (this.engine && this.engine.score) ? this.engine.score : 0;
    var scoreRow = document.createElement('p');
    scoreRow.className = 'alphasharkStatus';
    scoreRow.textContent = 'Score: ' + score;
    card.appendChild(scoreRow);

    var status = document.createElement('p');
    status.className = 'alphasharkStatus';
    status.id = 'alphasharkStartStatus';
    status.textContent = 'Take a breath. Press Enter or click Continue when ready.';
    card.appendChild(status);

    var button = document.createElement('button');
    button.type = 'button';
    button.id = 'alphasharkContinueButton';
    button.className = 'btn btn-default alphasharkStartButton';
    button.textContent = 'Continue';
    button.onclick = function (e) {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      self.continueToNextWave();
    };
    card.appendChild(button);

    host.appendChild(card);
  },

  _showWaveSplash: function () {
    if (this.destroyed || this.state !== 'active' || !this.scheduler) { return; }
    var completed = this.scheduler.waveNumber;
    var next = completed + 1;
    this.state = 'wave-splash';
    this._hideWaveBanner();
    this._clearAnswerBoxFlash();
    this._setInputEnabled(false, 'Wave ' + completed + ' complete');
    this._setButtons('Pause', 'End', false, true);
    this._renderWaveSplash(completed, next);
    if (this.startOverlay) { this.startOverlay.hidden = false; }
    var button = document.getElementById('alphasharkContinueButton');
    if (button) { try { button.focus(); } catch (e) {} }
  },

  continueToNextWave: function () {
    if (this.destroyed || this.state !== 'wave-splash') { return; }
    this._loadNextWave();
  },

  _loadNextWave: function () {
    if (this.destroyed || !this.scheduler ||
        (this.state !== 'active' && this.state !== 'wave-splash')) { return; }
    var self = this;
    var token = this._generation;
    var nextWave = this.scheduler.waveNumber + 1;
    this.state = 'loading-wave';
    this._hideWaveBanner();
    this._setInputEnabled(false, 'Loading next wave...');
    this._setButtons('Pause', 'End', false, false);
    this.renderStartScreen('Loading wave ' + nextWave + '...', {
      buttonText: 'Loading...', disabled: true
    });
    if (this.startOverlay) { this.startOverlay.hidden = false; }

    Promise.resolve(this.scheduler.beginNextWave()).then(function (loaded) {
      if (!self._isCurrent(token) || self.state !== 'loading-wave') { return; }
      if (!loaded.ok) {
        self._enterError('Could not load the next wave. Press Enter to retry.');
        return;
      }
      if (loaded.done) {
        self._finishGame('complete', self.scheduler.completionReason || 'exhausted');
        return;
      }
      if (!loaded.started) {
        if (self.scheduler.isExhausted && self.scheduler.isExhausted()) {
          self._finishGame('complete', self.scheduler.completionReason || 'exhausted');
        }
        else {
          self._enterError('No questions available. Press Enter to retry.');
        }
        return;
      }
      if (self.startOverlay) { self.startOverlay.hidden = true; }
      self._beginActiveWave(loaded.wave);
    }, function () {
      if (self._isCurrent(token) && self.state === 'loading-wave') {
        self._enterError('Could not load the next wave. Press Enter to retry.');
      }
    });
  },

  onFrame: function (dt, now) {
    if (this.destroyed) { return; }
    if (this.state === 'dying') {
      var dyingDt = Number(dt);
      if (!isFinite(dyingDt) || dyingDt < 0) { dyingDt = 0; }
      this._dyingElapsedMs += dyingDt;
      if (this._dyingElapsedMs >= this._gameOverAnimationMs) {
        this._showGameOverSplash();
      }
      return;
    }
    if (this.state === 'bite') {
      var biteDt = Number(dt);
      if (!isFinite(biteDt) || biteDt < 0) { biteDt = 0; }
      this._biteElapsedMs += biteDt;
      if (this._biteElapsedMs >= this._gameOverAnimationMs + this._biteSplashDelayMs) {
        this._showBiteSplash();
      }
      return;
    }
    if (this.state !== 'active' ||
        !this.engine || !this.adapter || !this.scheduler) { return; }
    var events = [];
    var ticked = this.adapter.tick(dt);
    if (Array.isArray(ticked)) { events = events.concat(ticked); }
    var missedEvents = [];
    for (var e = 0; e < events.length; e++) {
      if (events[e] && events[e].type === 'shark-missed') {
        missedEvents.push(events[e]);
      }
    }
    if (missedEvents.length) {
      this._emitEvents(events, now);
      this._beginBiteSequence(missedEvents);
      return;
    }
    if (this.engine.status === 'game-over') {
      this._emitEvents(events, now);
      this._beginGameOverSequence();
      return;
    }
    var sched = this.scheduler.tick(dt);
    if (sched && Array.isArray(sched.events) && sched.events.length) {
      events = events.concat(sched.events);
    }
    this._emitEvents(events, now);
    if (this.engine.status === 'game-over') {
      this._beginGameOverSequence();
      return;
    }
    if (!sched) { return; }
    if (sched.done) {
      this._finishGame('complete', sched.completionReason ||
                       this.scheduler.completionReason || 'exhausted');
      return;
    }
    if (sched.waveComplete) {
      this._showWaveSplash();
    }
  },

  _emitEvents: function (events, now) {
    if (!events || !events.length) { return; }
    if (this.renderer && typeof this.renderer.handleEvents === 'function') {
      this.renderer.handleEvents(events, now);
    }
    this._playEventsAudio(events);
  },

  submitWordFromBox: function () {
    if (this.state !== 'active' || !this.adapter) { return; }
    var box = document.getElementById('answerBox');
    var raw = box ? box.value : '';
    if (box) { box.value = ''; }
    if (!raw || !raw.trim()) { return; }
    var outcome = this.adapter.submitWord(raw);
    var result = (outcome && outcome.result) ? outcome.result : { accepted: false, reason: 'invalid' };
    var events = (outcome && Array.isArray(outcome.events)) ? outcome.events : [];
    this._emitEvents(events);
    if (result.accepted) {
      this._flashAnswerBox('flashCorrect');
    }
    else if (result.reason === 'duplicate') {
      this._flashAnswerBox('flashDuplicate');
    }
    else if (result.reason === 'wrong-answer') {
      this._flashAnswerBox('flashWrong');
    }
    else if (result.reason === 'invalid') {
      this._flashAnswerBox('flashTypo');
    }
    if (this.engine && this.engine.status === 'game-over') {
      this._beginGameOverSequence();
      return;
    }
    this._focusAnswerBox();
  },

  onAnswerKeydown: function (e) {
    if (!e) { return; }
    var key = e.key;
    var code = e.which || e.keyCode;
    var isEnter = key === 'Enter' || code === 13;
    var isSpace = key === ' ' || key === 'Spacebar' || code === 32;
    if (e.ctrlKey) {
      e.preventDefault();
      var box = document.getElementById('answerBox');
      if (box) { box.value = ''; }
      return;
    }
    if (e.isComposing) { return; }
    if (this.state === 'active') {
      if (isEnter || isSpace) {
        e.preventDefault();
        this.submitWordFromBox();
      }
    }
    else if (isEnter && (this.state === 'ready' || this.state === 'error')) {
      e.preventDefault();
      e.stopPropagation();
      this.startGame();
    }
  },

  onDocumentKeydown: function (e) {
    if (!e || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) { return; }
    var key = e.key;
    var code = e.which || e.keyCode;
    var isEnter = key === 'Enter' || code === 13;
    if (!isEnter) { return; }
    var target = e.target;
    if (target) {
      var tag = (target.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
          tag === 'BUTTON' || tag === 'A') {
        return;
      }
    }
    if (this.state === 'ready' || this.state === 'error' ||
        alphasharkStateTerminal(this.state)) {
      e.preventDefault();
      this.startGame();
    }
    else if (this.state === 'wave-splash') {
      e.preventDefault();
      this.continueToNextWave();
    }
    else if (this.state === 'bite-splash') {
      e.preventDefault();
      this.resumeAfterBite();
    }
    else if (this.state === 'active') {
      this._focusAnswerBox();
    }
  },

  onPauseButton: function () {
    this.togglePause();
  },

  onEndButton: function () {
    if (this.state === 'active' || this.state === 'paused' ||
        this.state === 'wave-splash' || this.state === 'bite-splash') {
      this.endGame();
    }
    else if (this.state === 'game-over' || this.state === 'ended' ||
             this.state === 'complete' || this.state === 'error' ||
             this.state === 'ready') {
      return this.startGame();
    }
  },

  togglePause: function () {
    if (this.state === 'active') {
      this._manualPause();
    }
    else if (this.state === 'paused') {
      this._resumeActive();
    }
  },

  _manualPause: function () {
    if (!this.engine) { return; }
    this.engine.pause();
    this.state = 'paused';
    this._hideWaveBanner();
    this._clearAnswerBoxFlash();
    this._setInputEnabled(false, 'Paused');
    this._setButtons('Resume', 'End', true, true);
  },

  _resumeActive: function () {
    if (!this.engine) { return; }
    this.engine.resume();
    this.state = 'active';
    this._setInputEnabled(true, 'Type a solution');
    this._setButtons('Pause', 'End', true, true);
    this._focusAnswerBox();
  },

  endGame: function () {
    if (this.state !== 'active' && this.state !== 'paused' &&
        this.state !== 'wave-splash' && this.state !== 'bite-splash') { return; }
    if (this.engine && (this.engine.status === 'running' ||
                        this.engine.status === 'paused')) {
      this.engine.end();
    }
    this._finishTerminal('ended', null);
  },

  _speciesBiteLabel: function (event) {
    var species = (event && event.species) || 'shark';
    if (this.renderer && typeof this.renderer.speciesBiteLabel === 'function') {
      return this.renderer.speciesBiteLabel(species);
    }
    return 'Shark Bite!';
  },

  _speciesName: function (event) {
    var species = (event && event.species) || 'shark';
    if (this.renderer && typeof this.renderer.speciesName === 'function') {
      return this.renderer.speciesName(species);
    }
    return 'Shark';
  },

  _biteHeading: function (missedEvents) {
    var events = Array.isArray(missedEvents) ? missedEvents : [];
    if (!events.length) { return 'Shark Bite!'; }
    var first = this._speciesBiteLabel(events[0]);
    for (var i = 1; i < events.length; i++) {
      if (this._speciesBiteLabel(events[i]) !== first) {
        return 'Fish Attack!';
      }
    }
    return first;
  },

  _beginBiteSequence: function (missedEvents) {
    if (this.destroyed) { return; }
    this.state = 'bite';
    this._biteElapsedMs = 0;
    this._pendingMissed = Array.isArray(missedEvents) ? missedEvents.slice() : [];
    this._stopAnswerAreaTimer();
    this._hideWaveBanner();
    this._clearAnswerBoxFlash();
    if (this.startOverlay) { this.startOverlay.hidden = true; }
    this._setInputEnabled(false, this._biteHeading(this._pendingMissed));
    this._setButtons('Pause', 'End', false, false);
  },

  _renderBiteSplash: function (health, maxHealth, missedEvents, fatal) {
    var host = this.startOverlay || this.stage;
    if (!host) { return; }
    var self = this;
    host.innerHTML = '';

    var card = document.createElement('div');
    card.className = 'alphasharkStart alphasharkBiteSplash';

    var heading = this._biteHeading(missedEvents);
    var showFishNames = heading === 'Fish Attack!';

    var title = document.createElement('h3');
    title.textContent = heading;
    card.appendChild(title);

    var max = (isFinite(Number(maxHealth)) && Number(maxHealth) > 0)
      ? Number(maxHealth) : 100;
    var current = isFinite(Number(health)) ? Number(health) : 0;
    if (current < 0) { current = 0; }
    if (current > max) { current = max; }
    var percent = Math.round((current / max) * 100);
    var healthRow = document.createElement('p');
    healthRow.className = 'alphasharkQuizName';
    healthRow.textContent = 'Health: ' + percent + '%';
    card.appendChild(healthRow);

    if (Array.isArray(missedEvents) && missedEvents.length) {
      var review = document.createElement('div');
      review.className = 'alphasharkBiteReview';
      for (var m = 0; m < missedEvents.length; m++) {
        var missed = missedEvents[m] || {};
        var block = document.createElement('div');
        block.className = 'alphasharkBiteShark';

        if (showFishNames) {
          var fish = document.createElement('p');
          fish.className = 'alphasharkBiteFish';
          fish.textContent = this._speciesName(missed);
          block.appendChild(fish);
        }

        var alphagram = document.createElement('p');
        alphagram.className = 'alphasharkBiteAlpha';
        alphagram.textContent = missed.displayAlpha || missed.alpha || '';
        block.appendChild(alphagram);

        var answers = Array.isArray(missed.answers) ? missed.answers : [];
        var typed = Array.isArray(missed.typedAnswers) ? missed.typedAnswers : [];
        var answerList = document.createElement('div');
        answerList.className = 'alphasharkBiteAnswers';
        for (var a = 0; a < answers.length; a++) {
          var answer = answers[a];
          var wasTyped = typed.indexOf(answer) !== -1;
          var item = document.createElement('span');
          item.className = 'alphasharkBiteAnswer ' + (wasTyped
            ? 'alphasharkBiteAnswerCorrect' : 'alphasharkBiteAnswerMissing');
          item.textContent = answer;
          item.setAttribute('aria-label',
                            answer + (wasTyped ? ' (correct)' : ' (missed)'));
          answerList.appendChild(item);
        }
        block.appendChild(answerList);
        review.appendChild(block);
      }
      card.appendChild(review);
    }

    var score = (this.engine && this.engine.score) ? this.engine.score : 0;
    var scoreRow = document.createElement('p');
    scoreRow.className = 'alphasharkStatus';
    scoreRow.textContent = 'Score: ' + score;
    card.appendChild(scoreRow);

    var status = document.createElement('p');
    status.className = 'alphasharkStatus';
    status.id = 'alphasharkStartStatus';
    status.textContent = fatal
      ? 'Out of health. Press Enter or click Continue.'
      : 'Take a breath. Press Enter or click Continue to resume.';
    card.appendChild(status);

    var button = document.createElement('button');
    button.type = 'button';
    button.id = 'alphasharkContinueButton';
    button.className = 'btn btn-default alphasharkStartButton';
    button.textContent = 'Continue';
    button.onclick = function (e) {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      self.resumeAfterBite();
    };
    card.appendChild(button);

    host.appendChild(card);
  },

  _showBiteSplash: function () {
    if (this.destroyed) { return; }
    this.state = 'bite-splash';
    this._hideWaveBanner();
    this._clearAnswerBoxFlash();
    var health = this.engine ? this.engine.health : 0;
    var maxHealth = this.engine ? this.engine.maxHealth : 100;
    var fatal = !!(this.engine && this.engine.status === 'game-over');
    this._renderBiteSplash(health, maxHealth, this._pendingMissed, fatal);
    if (this.startOverlay) { this.startOverlay.hidden = false; }
    this._setInputEnabled(false, this._biteHeading(this._pendingMissed));
    this._setButtons('Pause', 'End', false, true);
    var button = document.getElementById('alphasharkContinueButton');
    if (button) { try { button.focus(); } catch (e) {} }
  },

  resumeAfterBite: function () {
    if (this.destroyed || this.state !== 'bite-splash') { return; }
    if (this.engine && this.engine.status === 'game-over') {
      this._biteElapsedMs = 0;
      this._pendingMissed = [];
      this._showGameOverSplash();
      return;
    }
    this.state = 'active';
    this._biteElapsedMs = 0;
    this._pendingMissed = [];
    this._clearAnswerBoxFlash();
    if (this.startOverlay) { this.startOverlay.hidden = true; }
    this._setInputEnabled(true, 'Type a solution');
    this._setButtons('Pause', 'End', true, true);
    this._focusAnswerBox();
  },

  _beginGameOverSequence: function () {
    if (this.destroyed) { return; }
    this.state = 'dying';
    this._dyingElapsedMs = 0;
    this._pendingMissed = [];
    this._stopAnswerAreaTimer();
    this._hideWaveBanner();
    this._clearAnswerBoxFlash();
    if (this.startOverlay) { this.startOverlay.hidden = true; }
    this._setInputEnabled(false, 'Game over');
    this._setButtons('Pause', 'End', false, false);
  },

  _showGameOverSplash: function () {
    if (this.destroyed) { return; }
    this.state = 'game-over';
    this._stopAnswerAreaTimer();
    this._hideWaveBanner();
    this._clearAnswerBoxFlash();
    if (this.startOverlay) { this.startOverlay.hidden = true; }
    this._setInputEnabled(false, 'Press Enter to play again');
    this._setButtons('Pause', 'New Game', false, true);
    if (this.adapter && !this.adapter.destroyed) {
      try {
        var pending = this.adapter.stop();
        this._pendingStop = Promise.resolve(pending).catch(function () {});
      }
      catch (e) { this._pendingStop = Promise.resolve(); }
    }
    var button = document.getElementById('rightButton');
    if (button) { try { button.focus(); } catch (e) {} }
  },

  _finishGame: function (kind, completionReason) {
    if (this.destroyed) { return; }
    if (this.engine && (this.engine.status === 'running' ||
                        this.engine.status === 'paused')) {
      this.engine.end();
    }
    this._finishTerminal(kind, completionReason);
  },

  _finishTerminal: function (kind, completionReason) {
    this.state = kind;
    this.completionReason = completionReason || null;
    this._stopAnswerAreaTimer();
    this._hideWaveBanner();
    this._clearAnswerBoxFlash();
    if (this.startOverlay) { this.startOverlay.hidden = true; }
    this._setInputEnabled(false, 'Press Enter to play again');
    this._setButtons('Pause', 'New Game', false, true);
    if (this.adapter && !this.adapter.destroyed) {
      try {
        var pending = this.adapter.stop();
        this._pendingStop = Promise.resolve(pending).catch(function () {});
      }
      catch (e) { this._pendingStop = Promise.resolve(); }
    }
    var button = document.getElementById('rightButton');
    if (button) { try { button.focus(); } catch (e) {} }
  },

  getRenderSnapshot: function () {
    if (!this.engine) {
      return {
        status: 'ready',
        health: 100,
        maxHealth: 100,
        score: 0,
        streak: 0,
        sharks: [],
        finished: []
      };
    }
    var snapshot = this.engine.getSnapshot();
    if (this.state === 'complete') {
      snapshot.status = (this.completionReason === 'victory') ? 'victory' : 'quiz-complete';
      snapshot.maxWaves = this.scheduler ? this.scheduler.config.maxWaves : null;
    }
    else if (this.state === 'ended') {
      snapshot.status = 'ended';
    }
    else if (this.state === 'dying' || this.state === 'bite' ||
             this.state === 'bite-splash') {
      // Keep the canvas overlay hidden while a bite is being reviewed.
      snapshot.status = 'running';
    }
    else if (this.state === 'ready' || this.state === 'loading' ||
             this.state === 'error') {
      snapshot.status = 'ready';
    }
    return snapshot;
  },

  _getSound: function (name) {
    if (typeof Audio === 'undefined') { return null; }
    if (!this._sounds) { this._sounds = {}; }
    if (!this._sounds[name]) {
      var paths = {
        laser: 'audio/laserShot.mp3',
        laser2: 'audio/laserShot2.mp3',
        chime: 'audio/chimeMilestone.mp3',
        chomp: 'audio/chomp.mp3'
      };
      if (!paths[name]) { return null; }
      try { this._sounds[name] = new Audio(paths[name]); }
      catch (e) { this._sounds[name] = null; }
    }
    return this._sounds[name];
  },

  _soundEnabled: function () {
    if (typeof localStorage === 'undefined') { return true; }
    if (typeof localStorage.soundEnabled === 'undefined' ||
        localStorage.soundEnabled === '') {
      localStorage.soundEnabled = 'true';
    }
    return localStorage.soundEnabled == 'true';
  },

  _refreshMuteButton: function () {
    if (!this.muteButton) { return; }
    var enabled = this._soundEnabled();
    this.muteButton.textContent = enabled ? '\uD83D\uDD0A Sound' : '\uD83D\uDD07 Muted';
    this.muteButton.title = enabled ? 'Mute sound' : 'Unmute sound';
    this.muteButton.setAttribute('aria-label', 'Mute sound');
    this.muteButton.setAttribute('aria-pressed', enabled ? 'false' : 'true');
  },

  _stopAllSounds: function () {
    if (!this._sounds) { return; }
    var sounds = this._sounds;
    Object.keys(sounds).forEach(function (key) {
      var audio = sounds[key];
      if (audio && typeof audio.pause === 'function') {
        try { audio.pause(); } catch (e) {}
      }
    });
  },

  toggleSound: function () {
    var enabled = !this._soundEnabled();
    if (typeof localStorage !== 'undefined') {
      localStorage.soundEnabled = enabled ? 'true' : 'false';
    }
    if (!enabled) { this._stopAllSounds(); }
    this._refreshMuteButton();
    this._focusAnswerBox();
  },

  _playSound: function (name) {
    if (typeof localStorage === 'undefined' || localStorage.soundEnabled != 'true') {
      return;
    }
    var audio = this._getSound(name);
    if (!audio || typeof audio.play !== 'function') { return; }
    try {
      if (typeof audio.pause === 'function') { audio.pause(); }
      try { audio.currentTime = 0; } catch (e) {}
      var result = audio.play();
      if (result && typeof result.catch === 'function') { result.catch(function () {}); }
    }
    catch (e) {}
  },

  _playEventsAudio: function (events) {
    if (!events || !events.length) { return; }
    for (var i = 0; i < events.length; i++) {
      var type = events[i] && events[i].type;
      if (type === 'word-accepted') {
        this._laserToggle = 1 - this._laserToggle;
        this._playSound(this._laserToggle ? 'laser2' : 'laser');
      }
      else if (type === 'shark-solved') {
        this._playSound('chime');
      }
      else if (type === 'shark-missed') {
        this._playSound('chomp');
      }
    }
  },

  setQuizInfo: function (quizinfo) {
    var info = normalizeAlphasharkQuizInfo(quizinfo);
    this.quizid = info.quizid;
    this.quizname = info.quizname;
    var quizName = document.getElementById('alphasharkQuizName');
    if (quizName) { quizName.textContent = this.quizname; }
  },

  destroy: function () {
    if (this.destroyed) { return; }
    this.destroyed = true;
    this.state = 'destroyed';
    this._generation += 1;
    this._clearAnswerBoxFlash();
    this._hideWaveBanner();
    if (this._boundDocumentKeydown) {
      document.removeEventListener('keydown', this._boundDocumentKeydown);
      this._boundDocumentKeydown = null;
    }
    this._stopAnswerAreaTimer();
    $('#leftButton, #rightButton, #answerBox, #alphasharkMuteButton').off('.alphashark');
    var oldAdapter = this.adapter;
    this.adapter = null;
    if (oldAdapter) {
      try { oldAdapter.stop(); } catch (e) {}
      try { oldAdapter.destroy(); } catch (e) {}
    }
    this.engine = null;
    this.scheduler = null;
    if (this.renderer) {
      this.renderer.setFrameHook(null);
      this.renderer.destroy();
      this.renderer = null;
    }
    if (this._sounds) {
      var sounds = this._sounds;
      this._sounds = null;
      Object.keys(sounds).forEach(function (key) {
        var audio = sounds[key];
        if (audio && typeof audio.pause === 'function') {
          try { audio.pause(); } catch (e) {}
        }
      });
    }
    if (this.wrapper && window.alphasharkWrapper === this.wrapper) {
      try { delete window.alphasharkWrapper; }
      catch (e) { window.alphasharkWrapper = undefined; }
    }
    if (typeof alphashark !== 'undefined' && alphashark === this) {
      alphashark = null;
    }
  }
};

// The top navbar is server-rendered by login/getNavbar, so add Alphashark's
// entry here after the navbar HTML arrives. It uses the same Go ("MY") path
// as the other game entries and is only called when the feature flag is on.
function addAlphasharkNavbarItem() {
  if (document.getElementById('navAlphashark')) { return; }
  var menu = document.getElementById('menuList');
  if (!menu) { return; }

  var item = document.createElement('li');
  item.id = 'navAlphashark';
  var link = document.createElement('a');
  link.href = '#';
  link.textContent = 'Alphashark';
  var newTag = document.createElement('span');
  newTag.style.color = 'red';
  newTag.textContent = '\u00a0NEW!';
  link.appendChild(newTag);
  link.onclick = function (event) {
    if (event) { event.preventDefault(); }
    if (typeof overview !== 'undefined' && overview &&
        typeof overview.setGoAction === 'function') {
      overview.setGoAction({ context: 'MY', value: 3 });
      if (typeof overviewUI !== 'undefined' && overviewUI &&
          typeof overviewUI.update === 'function') {
        overviewUI.update('MY_GO_SET_DEFAULT', 3);
        overviewUI.update('SEARCH_GO_SET_DEFAULT', 3);
      }
      if (typeof overview.go === 'function') { overview.go('MY'); }
    }
    else if (typeof initAlphashark === 'function') {
      initAlphashark();
    }
  };
  item.appendChild(link);

  var children = Array.prototype.slice.call(menu.children);
  var widgets = null;
  for (var i = 0; i < children.length; i++) {
    var anchor = children[i].querySelector ? children[i].querySelector('a') : null;
    if (anchor && anchor.textContent.trim().indexOf('Widgets') === 0) {
      widgets = children[i];
      break;
    }
  }
  if (widgets) { menu.insertBefore(item, widgets); }
  else { menu.appendChild(item); }
}

function initAlphashark(quizinfo) {
  var info = normalizeAlphasharkQuizInfo(quizinfo);
  var panel = document.getElementById('pan_1_h');
  var panelExists = !!panel;

  if (panelExists && alphashark) {
    if (alphasharkStateInProgress(alphashark.state)) {
      if (Number(alphashark.quizid) !== Number(info.quizid)) {
        if (!window.confirm('A new quiz has been sent to Alphashark. Abort current quiz?')) {
          return;
        }
        alphashark.destroy();
      }
      else {
        alphashark.focus();
        return;
      }
    }
    else if (alphashark.state === 'ready') {
      alphashark.setQuizInfo(info);
      return;
    }
    else {
      if (Number(alphashark.quizid) === Number(info.quizid)) {
        alphashark.focus();
        return;
      }
      alphashark.destroy();
    }
  }

  if (!panelExists) {
    if (alphashark) { alphashark.destroy(); }
    if (typeof stopScrollTimer === 'function') { stopScrollTimer(); }
    generatePanel(1, {
      contentClass: 'panelContentDefault',
      title: 'Alphashark',
      minimizeObject: 'content_pan_1_h',
      variant: 'h',
      closeButton: false,
      refreshButton: false,
      floatable: true,
      tooltip: '<p>Type every solution for each alphagram to zap its shark.</p>'
    }, 'leftArea');
  }
  else {
    if (alphashark) { alphashark.destroy(); }
    var content = document.getElementById('content_pan_1_h');
    if (content) { content.innerHTML = ''; }
  }

  if (typeof registerPanelCleanup === 'function') {
    registerPanelCleanup('1_h', function () {
      if (alphashark) { alphashark.destroy(); }
    });
  }

  var game = new Alphashark(info);
  alphashark = game;
  game.generateDOM();
}
