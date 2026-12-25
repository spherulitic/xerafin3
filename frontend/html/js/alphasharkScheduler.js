// Alphashark workload-aware wave scheduler (#941).
//
// DOM-free pacing layer between the study adapter and the rules engine. It
// requests complete locked waves, chooses which shark to send next, assigns a
// lane and crossing time, and enforces workload/concurrency limits. The session
// (#942) owns the frame loop and forwards spawn events to the renderer.
function AlphasharkScheduler(options) {
  options = options || {};
  this.config = AlphasharkScheduler.mergeConfig(options.config);
  this.adapter = options.adapter || null;
  this.engine = options.engine || (this.adapter && this.adapter.engine) || null;
  this.random = (typeof options.random === 'function') ? options.random : Math.random;
  this.reset();
}

AlphasharkScheduler.DEFAULT_CONFIG = {
  // Waves are a fixed set of sharks: 4, 6, 8, ... capped at 20.
  waveBaseSize: 4,
  waveSizeGrowth: 2,
  maxWaveSize: 20,
  // Optional run cap; 0/null disables the cap. 25 waves = 428 sharks.
  maxWaves: 25,

  // Four logical lanes are available in the current arena.
  laneCount: 4,

  // Workload = solutions * wordLength + recall units for extra solutions.
  extraSolutionRecallUnits: 3,

  // Crossing time = base + workload * msPerWorkUnit * speedMultiplier.
  // Both work terms are scaled together so the fish swim ~20% slower.
  baseCrossingMs: 15000,
  msPerWorkUnit: 437.5,

  // User preference multipliers (1 = default). Swim speed divides crossing
  // time; spawn speed divides spawn interval/pauses; workload scales the
  // concurrent workload caps.
  swimSpeedFactor: 1,
  spawnSpeedFactor: 1,
  workloadFactor: 1,

  // Wave difficulty ramps by wave number (not by a wave timer).
  initialSpawnCount: 2,
  baseMinBoardWorkload: 18,
  minBoardWorkloadPerWave: 4,
  maxMinBoardWorkload: 50,
  baseMaxWorkload: 36,
  maxWorkloadPerWave: 6,
  maxWorkload: 90,
  basePreferredSolutions: 2,
  preferredSolutionsPerWave: 1,
  maxPreferredSolutions: 5,
  baseTargetWorkload: 16,
  targetWorkloadPerWave: 7,
  baseSpawnIntervalMs: 10000,
  spawnIntervalReductionPerWave: 350,
  minSpawnIntervalMs: 1000,
  // When the board is empty, don't make the player wait out the rest of the
  // full spawn interval before the next shark in the wave.
  emptyBoardPauseMs: 1000,
  // When below the minimum desired on-screen workload, spawn sooner than the
  // normal wave cooldown (but not instantly).
  lowWorkloadPauseMs: 7000,
  speedMultiplierBase: 1.25,
  speedMultiplierReductionPerWave: 0.07,
  minSpeedMultiplier: 0.85
};

AlphasharkScheduler.mergeConfig = function (custom) {
  var defaults = AlphasharkScheduler.DEFAULT_CONFIG;
  var result = {};
  Object.keys(defaults).forEach(function (key) {
    var value = (custom && typeof custom[key] !== 'undefined')
      ? Number(custom[key]) : defaults[key];
    if (!isFinite(value)) { value = defaults[key]; }
    if (key === 'laneCount' || key === 'waveBaseSize' ||
        key === 'waveSizeGrowth' || key === 'maxWaveSize' ||
        key === 'maxWaves' || key === 'maxPreferredSolutions' ||
        key === 'initialSpawnCount') {
      value = Math.floor(value);
    }
    if (key === 'laneCount' || key === 'waveBaseSize' ||
        key === 'maxWaveSize') {
      if (value < 1) { value = defaults[key]; }
    }
    else if (key === 'swimSpeedFactor' || key === 'spawnSpeedFactor' ||
             key === 'workloadFactor') {
      if (!(value > 0)) { value = defaults[key]; }
    }
    else if (value < 0) {
      value = defaults[key];
    }
    result[key] = value;
  });
  return result;
};

function alphasharkSchedulerFactor(config, key) {
  var value = Number(config && config[key]);
  if (!isFinite(value) || value <= 0) { return 1; }
  return value;
}

AlphasharkScheduler.workloadFor = function (solutionCount, wordLength, config) {
  config = config || AlphasharkScheduler.DEFAULT_CONFIG;
  var solutions = Math.floor(Number(solutionCount));
  var length = Number(wordLength);
  if (!isFinite(solutions) || solutions <= 0) { return 0; }
  if (!isFinite(length) || length <= 0) { return 0; }
  var recall = Number(config.extraSolutionRecallUnits);
  if (!isFinite(recall) || recall < 0) {
    recall = AlphasharkScheduler.DEFAULT_CONFIG.extraSolutionRecallUnits;
  }
  return solutions * length + Math.max(0, solutions - 1) * recall;
};

AlphasharkScheduler.crossingTimeFor = function (workload, speedMultiplier, config) {
  config = config || AlphasharkScheduler.DEFAULT_CONFIG;
  var work = Number(workload);
  if (!isFinite(work) || work < 0) { work = 0; }
  var speed = Number(speedMultiplier);
  if (!isFinite(speed) || speed <= 0) { speed = 1; }
  var raw = Number(config.baseCrossingMs) +
            work * Number(config.msPerWorkUnit) * speed;
  var swimFactor = alphasharkSchedulerFactor(config, 'swimSpeedFactor');
  return Math.max(1, Math.round(raw / swimFactor));
};

AlphasharkScheduler.waveSizeFor = function (waveNumber, config) {
  config = config || AlphasharkScheduler.DEFAULT_CONFIG;
  var wave = Math.max(1, Math.floor(Number(waveNumber) || 1));
  return Math.min(
    config.maxWaveSize,
    config.waveBaseSize + (wave - 1) * config.waveSizeGrowth
  );
};

AlphasharkScheduler.difficultyForWave = function (waveNumber, config) {
  config = config || AlphasharkScheduler.DEFAULT_CONFIG;
  var wave = Math.max(1, Math.floor(Number(waveNumber) || 1));
  var step = wave - 1;
  var spawnFactor = alphasharkSchedulerFactor(config, 'spawnSpeedFactor');
  var workloadFactor = alphasharkSchedulerFactor(config, 'workloadFactor');
  var rawMaxWorkload = Math.min(
    config.maxWorkload,
    config.baseMaxWorkload + step * config.maxWorkloadPerWave
  );
  var maxWorkload = Math.max(1, Math.round(rawMaxWorkload * workloadFactor));
  var rawMinBoardWorkload = Math.min(
    config.maxMinBoardWorkload,
    config.baseMinBoardWorkload + step * config.minBoardWorkloadPerWave
  );
  var minBoardWorkload = Math.max(
    1, Math.round(rawMinBoardWorkload * workloadFactor));
  minBoardWorkload = Math.min(minBoardWorkload, maxWorkload);
  var preferredMaxSolutions = Math.min(
    config.maxPreferredSolutions,
    config.basePreferredSolutions + step * config.preferredSolutionsPerWave
  );
  var rawTargetWorkload = Math.min(
    rawMaxWorkload,
    config.baseTargetWorkload + step * config.targetWorkloadPerWave
  );
  var targetWorkload = Math.min(
    maxWorkload,
    Math.round(rawTargetWorkload * workloadFactor)
  );
  var rawSpawnIntervalMs = Math.max(
    config.minSpawnIntervalMs,
    config.baseSpawnIntervalMs - step * config.spawnIntervalReductionPerWave
  );
  var spawnIntervalMs = Math.max(
    250, Math.round(rawSpawnIntervalMs / spawnFactor));
  var lowWorkloadPauseMs = Math.max(
    250, Math.round(Number(config.lowWorkloadPauseMs) / spawnFactor));
  var emptyBoardPauseMs = Math.max(
    250, Math.round(Number(config.emptyBoardPauseMs) / spawnFactor));
  var speedMultiplier = Math.max(
    config.minSpeedMultiplier,
    config.speedMultiplierBase - step * config.speedMultiplierReductionPerWave
  );
  return {
    wave: wave,
    maxWorkload: maxWorkload,
    minBoardWorkload: minBoardWorkload,
    preferredMaxSolutions: Math.floor(preferredMaxSolutions),
    targetWorkload: targetWorkload,
    spawnIntervalMs: spawnIntervalMs,
    lowWorkloadPauseMs: lowWorkloadPauseMs,
    emptyBoardPauseMs: emptyBoardPauseMs,
    speedMultiplier: speedMultiplier
  };
};

function alphasharkSchedulerAlphaCompare(a, b) {
  if (a.alpha < b.alpha) { return -1; }
  if (a.alpha > b.alpha) { return 1; }
  return 0;
}

AlphasharkScheduler.prototype = {
  constructor: AlphasharkScheduler,

  reset: function () {
    this.waveNumber = 0;
    this.waveQuestions = [];
    this.waveActive = false;
    this.loadingWave = false;
    this.complete = false;
    this.completionReason = null;
    this.cooldownMs = 0;
    this._openingSpawnsRemaining = 0;
    this.spawnedCount = 0;
    this.lastSpawn = null;
    this.lastError = null;
    this._loadPromise = null;
    return this;
  },

  isExhausted: function () {
    return this.complete;
  },

  needsWave: function () {
    return !this.complete && !this.waveActive && !this.loadingWave;
  },

  // Load the next complete wave (one locked request through the adapter).
  // Resolves with {ok, started, done, wave, questions}; load failures are
  // returned as {ok:false,error} without advancing the wave number.
  beginNextWave: function () {
    var self = this;
    if (this._loadPromise) { return this._loadPromise; }
    if (this.complete) {
      return Promise.resolve({
        ok: true, started: false, done: true, wave: this.waveNumber,
        questions: []
      });
    }
    if (this.waveActive) {
      return Promise.resolve({
        ok: true, started: false, done: false, wave: this.waveNumber,
        questions: []
      });
    }
    if (!this.adapter || !this.engine) {
      return Promise.resolve({
        ok: false, started: false, done: false, wave: this.waveNumber,
        questions: [], error: new Error('AlphasharkScheduler requires an adapter and engine')
      });
    }

    var nextWave = this.waveNumber + 1;
    var size = AlphasharkScheduler.waveSizeFor(nextWave, this.config);
    this.loadingWave = true;
    this.lastError = null;
    this._loadPromise = Promise.resolve()
      .then(function () { return self.adapter.requestWave(size); })
      .then(function (pool) {
        self.loadingWave = false;
        self._loadPromise = null;
        var questions = Array.isArray(pool) ? pool.slice() : [];
        if (questions.length === 0) {
          if (typeof self.adapter.isExhausted === 'function' &&
              self.adapter.isExhausted()) {
            self.complete = true;
            self.completionReason = 'exhausted';
            return {
              ok: true, started: false, done: true, wave: self.waveNumber,
              questions: [], completionReason: 'exhausted'
            };
          }
          return {
            ok: true, started: false, done: false, wave: self.waveNumber,
            questions: [], reason: 'empty-pool'
          };
        }
        self.waveNumber = nextWave;
        self.waveQuestions = questions;
        self.waveActive = true;
        self.cooldownMs = 0;
        self._openingSpawnsRemaining = Math.max(
          0, Math.min(Math.floor(self.config.initialSpawnCount), questions.length));
        return {
          ok: true, started: true, done: false, wave: self.waveNumber,
          questions: self.waveQuestions.slice()
        };
      }, function (error) {
        self.loadingWave = false;
        self._loadPromise = null;
        self.lastError = error;
        return {
          ok: false, started: false, done: false, wave: self.waveNumber,
          questions: [], error: error
        };
      });
    return this._loadPromise;
  },

  // Advance cooldown and try to spawn one shark from the current wave.
  // Returns a small result object consumed by the session loop.
  tick: function (deltaMs) {
    var result = {
      spawned: null,
      events: [],
      done: this.complete,
      completionReason: this.completionReason,
      wave: this.waveNumber,
      waveComplete: false,
      waveActive: this.waveActive,
      reason: 'inactive',
      lane: null,
      travelMs: null,
      workload: null
    };
    if (!this.engine || !this.adapter) { return result; }
    if (this.complete) { result.reason = 'done'; return result; }
    if (this.engine.status !== 'running') { return result; }

    var dt = Number(deltaMs);
    if (!isFinite(dt) || dt < 0) { dt = 0; }
    if (this.cooldownMs > 0) {
      this.cooldownMs = Math.max(0, this.cooldownMs - dt);
    }

    if (!this.waveActive) {
      result.reason = this.loadingWave ? 'wave-loading' : 'no-wave';
      return result;
    }

    var snapshot = this.engine.getSnapshot();
    var activeSharks = (snapshot && Array.isArray(snapshot.sharks))
      ? snapshot.sharks : [];

    if (this.waveQuestions.length === 0 && activeSharks.length === 0) {
      this.waveActive = false;
      result.waveComplete = true;
      result.waveActive = false;
      var exhausted = (typeof this.adapter.isExhausted === 'function' &&
                       this.adapter.isExhausted());
      var maxWaves = Number(this.config.maxWaves);
      var victory = isFinite(maxWaves) && maxWaves > 0 &&
                    this.waveNumber >= maxWaves;
      if (exhausted || victory) {
        this.complete = true;
        this.completionReason = victory ? 'victory' : 'exhausted';
        result.done = true;
        result.reason = victory ? 'victory' : 'done';
        result.completionReason = this.completionReason;
      }
      else {
        result.reason = 'wave-complete';
      }
      return result;
    }

    var difficulty = AlphasharkScheduler.difficultyForWave(this.waveNumber, this.config);
    var activeAlphas = Object.create(null);
    var activeLanes = Object.create(null);
    var activeWorkload = 0;
    for (var i = 0; i < activeSharks.length; i++) {
      var active = activeSharks[i];
      activeAlphas[active.alpha] = true;
      activeLanes[active.lane] = true;
      activeWorkload += AlphasharkScheduler.workloadFor(
        (active.remaining && active.remaining.length) || 0,
        active.alpha ? active.alpha.length : 0,
        this.config
      );
    }

    if (this.waveQuestions.length > 0 && activeSharks.length === 0 &&
        this.cooldownMs > difficulty.emptyBoardPauseMs) {
      this.cooldownMs = difficulty.emptyBoardPauseMs;
    }
    else if (this.waveQuestions.length > 0 && activeSharks.length > 0 &&
             activeWorkload < difficulty.minBoardWorkload &&
             this.cooldownMs > difficulty.lowWorkloadPauseMs) {
      this.cooldownMs = difficulty.lowWorkloadPauseMs;
    }
    if (this.cooldownMs > 0) {
      result.reason = 'cooldown';
      return result;
    }

    var freeLanes = [];
    for (var l = 0; l < this.config.laneCount; l++) {
      if (!activeLanes[l]) { freeLanes.push(l); }
    }
    if (freeLanes.length === 0) {
      result.reason = 'no-lane';
      return result;
    }

    var candidates = [];
    for (var q = 0; q < this.waveQuestions.length; q++) {
      var question = this.waveQuestions[q];
      if (!question || !question.alpha || activeAlphas[question.alpha]) { continue; }
      var answers = Array.isArray(question.answers) ? question.answers : [];
      if (answers.length < 1) { continue; }
      candidates.push({
        question: question,
        alpha: question.alpha,
        solutionCount: answers.length,
        workload: AlphasharkScheduler.workloadFor(
          answers.length, question.alpha.length, this.config)
      });
    }
    if (candidates.length === 0) {
      result.reason = 'no-candidate';
      return result;
    }

    var capacity = Math.max(0, difficulty.maxWorkload - activeWorkload);
    var preferred = [];
    for (var p = 0; p < candidates.length; p++) {
      var candidate = candidates[p];
      if (candidate.solutionCount <= difficulty.preferredMaxSolutions &&
          candidate.workload <= capacity) {
        preferred.push(candidate);
      }
    }

    var choice = null;
    if (preferred.length > 0) {
      choice = this._pickClosest(preferred, difficulty.targetWorkload);
    }
    else if (activeSharks.length === 0) {
      // A hard wave/pool still must not deadlock: play its least-work shark
      // alone, with its full workload-based crossing time.
      choice = this._pickLeast(candidates);
    }
    else {
      result.reason = 'no-space';
      return result;
    }

    if (!choice) {
      result.reason = 'no-candidate';
      return result;
    }

    var randomValue = Number(this.random());
    if (!isFinite(randomValue) || randomValue < 0) { randomValue = 0; }
    if (randomValue >= 1) { randomValue = randomValue - Math.floor(randomValue); }
    var lane = freeLanes[Math.min(freeLanes.length - 1,
                               Math.floor(randomValue * freeLanes.length))];
    var travelMs = AlphasharkScheduler.crossingTimeFor(
      choice.workload, difficulty.speedMultiplier, this.config);

    var spawned = this.adapter.spawnShark(choice.question, {
      lane: lane,
      travelMs: travelMs
    });
    var spawnEvents = (spawned && Array.isArray(spawned.events))
      ? spawned.events : [];
    result.spawned = spawned || null;
    result.events = spawnEvents;
    result.lane = lane;
    result.travelMs = travelMs;
    result.workload = choice.workload;

    if (!spawned || !spawned.ok) {
      if (spawned && (spawned.reason === 'invalid-shark' ||
                      spawned.reason === 'not-in-pool')) {
        this._removeWaveQuestion(choice.question);
      }
      result.spawned = null;
      result.reason = 'spawn-failed';
      return result;
    }

    this._removeWaveQuestion(choice.question);
    if (this._openingSpawnsRemaining > 0) {
      this._openingSpawnsRemaining -= 1;
    }
    this.cooldownMs = (this._openingSpawnsRemaining > 0)
      ? 0 : difficulty.spawnIntervalMs;
    this.spawnedCount += 1;
    this.lastSpawn = {
      wave: this.waveNumber,
      alpha: choice.alpha,
      questionId: spawned.question ? spawned.question.alpha : choice.alpha,
      sharkId: spawned.sharkId,
      lane: lane,
      travelMs: travelMs,
      workload: choice.workload,
      solutionCount: choice.solutionCount,
      spawnIntervalMs: difficulty.spawnIntervalMs
    };
    result.reason = 'spawned';
    result.waveActive = true;
    return result;
  },

  getState: function () {
    return {
      waveNumber: this.waveNumber,
      waveActive: this.waveActive,
      loadingWave: this.loadingWave,
      complete: this.complete,
      completionReason: this.completionReason,
      cooldownMs: this.cooldownMs,
      spawnedCount: this.spawnedCount,
      remainingInWave: this.waveQuestions.length,
      lastSpawn: this.lastSpawn ? Object.assign({}, this.lastSpawn) : null,
      lastError: this.lastError
    };
  },

  _removeWaveQuestion: function (question) {
    var index = this.waveQuestions.indexOf(question);
    if (index !== -1) { this.waveQuestions.splice(index, 1); }
  },

  _pickClosest: function (candidates, target) {
    var best = null;
    var bestDiff = Infinity;
    for (var i = 0; i < candidates.length; i++) {
      var candidate = candidates[i];
      var diff = Math.abs(candidate.workload - target);
      if (!best || diff < bestDiff ||
          (diff === bestDiff && alphasharkSchedulerAlphaCompare(candidate, best) < 0)) {
        best = candidate;
        bestDiff = diff;
      }
    }
    return best;
  },

  _pickLeast: function (candidates) {
    var best = null;
    for (var i = 0; i < candidates.length; i++) {
      var candidate = candidates[i];
      if (!best ||
          candidate.workload < best.workload ||
          (candidate.workload === best.workload &&
           alphasharkSchedulerAlphaCompare(candidate, best) < 0)) {
        best = candidate;
      }
    }
    return best;
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AlphasharkScheduler: AlphasharkScheduler };
}
