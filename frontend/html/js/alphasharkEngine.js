// Alphashark pure game-rules engine (#938).
//
// No DOM, jQuery, Canvas, network, or real timers live here. The adapter owns
// quiz/cardbox questions and submission; the renderer owns pixels. This file
// owns shark state, word resolution, movement in logical progress, health,
// scoring, and the semantic event queue.
//
// Words and answers are stored uppercase. Movement is logical progress from 0
// (spawn side) to 1 (player side), advanced only by tick() calls while the
// engine is running. A shark is solved only after every answer is typed.

function alphasharkNormalizeWord(value) {
  if (typeof value === 'undefined' || value === null) { return ''; }
  return String(value).trim().toUpperCase();
}

function alphasharkAnswerSet(answers) {
  if (!Array.isArray(answers)) { return []; }
  var seen = Object.create(null);
  var result = [];
  for (var i = 0; i < answers.length; i++) {
    var word = alphasharkNormalizeWord(answers[i]);
    if (!word || seen[word]) { continue; }
    seen[word] = true;
    result.push(word);
  }
  return result;
}

function alphasharkAlphaOf(word) {
  return word.split('').sort().join('');
}

function alphasharkAnswersMatchAlpha(alpha, answers) {
  for (var i = 0; i < answers.length; i++) {
    var sorted = answers[i].split('').sort().join('');
    if (sorted !== alpha) { return false; }
  }
  return true;
}

function alphasharkNonNegative(value, fallback) {
  var n = Number(value);
  if (!isFinite(n) || n < 0) { return fallback; }
  return n;
}

function alphasharkPositive(value, fallback) {
  var n = Number(value);
  if (!isFinite(n) || !(n > 0)) { return fallback; }
  return n;
}

function alphasharkCopyShark(shark) {
  return {
    id: shark.id,
    questionId: shark.questionId,
    alpha: shark.alpha,
    displayAlpha: shark.displayAlpha,
    answers: shark.answers.slice(),
    remaining: shark.remaining.slice(),
    typedAnswers: shark.typedAnswers.slice(),
    lane: shark.lane,
    travelMs: shark.travelMs,
    elapsedMs: shark.elapsedMs,
    progress: shark.progress,
    state: shark.state
  };
}

function AlphasharkEngine(options) {
  options = options || {};
  this.config = {
    // Each accepted solution is worth a flat wordPoints. Solving a shark adds
    // wordLength² (times completionBonusPerLengthSquared) plus the streak
    // bonus, making length the dominant scoring factor.
    wordPoints: alphasharkNonNegative(options.wordPoints, 10),
    completionBonusPerLengthSquared: alphasharkNonNegative(
      options.completionBonusPerLengthSquared, 1),
    streakBonus: alphasharkNonNegative(options.streakBonus, 5),
    maxHealth: alphasharkPositive(options.maxHealth, 100),
    answerHeal: alphasharkNonNegative(options.answerHeal, 1),
    solveHeal: alphasharkNonNegative(options.solveHeal, 2),
    wrongAnswerDamage: alphasharkNonNegative(options.wrongAnswerDamage, 2),
    missDamage: alphasharkNonNegative(options.missDamage, 24)
  };
  this.maxHealth = this.config.maxHealth;
  this.reset();
}

AlphasharkEngine.prototype = {
  constructor: AlphasharkEngine,

  reset: function () {
    this.status = 'ready'; // ready | running | paused | ended | game-over
    this.health = this.maxHealth;
    this.score = 0;
    this.streak = 0;
    this.elapsedMs = 0;
    this.sharks = [];
    this.finished = [];
    this._events = [];
    this._nextSharkId = 1;
    return this;
  },

  start: function () {
    if (this.status !== 'ready') { return false; }
    this.status = 'running';
    return true;
  },

  pause: function () {
    if (this.status !== 'running') { return false; }
    this.status = 'paused';
    return true;
  },

  resume: function () {
    if (this.status !== 'paused') { return false; }
    this.status = 'running';
    return true;
  },

  end: function () {
    if (this.status !== 'running' && this.status !== 'paused') { return false; }
    this.status = 'ended';
    return true;
  },

  // Add a shark to the active board. Returns {ok, sharkId} or an error reason.
  // The adapter/scheduler normally prevents duplicate alphagrams with lock=true;
  // this check is the engine-level guard against duplicate active sharks.
  spawnShark: function (data) {
    if (this.status !== 'running') {
      return { ok: false, reason: 'not-running' };
    }
    if (!data || typeof data !== 'object') {
      return { ok: false, reason: 'invalid-shark' };
    }

    var alpha = alphasharkNormalizeWord(data.alpha);
    var answers = alphasharkAnswerSet(data.answers);
    if (!alpha || answers.length === 0 || !alphasharkAnswersMatchAlpha(alpha, answers)) {
      return { ok: false, reason: 'invalid-shark' };
    }
    var displayAlpha = (typeof data.displayAlpha === 'string')
      ? (alphasharkNormalizeWord(data.displayAlpha) || alpha)
      : alpha;

    var travelMs = Number(data.travelMs);
    if (!isFinite(travelMs) || travelMs <= 0) {
      return { ok: false, reason: 'invalid-shark' };
    }

    var lane = (typeof data.lane === 'undefined') ? 0 : Number(data.lane);
    if (!isFinite(lane) || Math.floor(lane) !== lane || lane < 0) {
      return { ok: false, reason: 'invalid-shark' };
    }

    for (var i = 0; i < this.sharks.length; i++) {
      if (this.sharks[i].alpha === alpha) {
        return { ok: false, reason: 'duplicate-alphagram' };
      }
    }

    var shark = {
      id: this._nextSharkId++,
      questionId: (typeof data.questionId === 'undefined') ? null : data.questionId,
      alpha: alpha,
      displayAlpha: displayAlpha,
      answers: answers.slice(),
      remaining: answers.slice(),
      typedAnswers: [],
      lane: lane,
      travelMs: travelMs,
      elapsedMs: 0,
      progress: 0,
      state: 'swimming'
    };
    this.sharks.push(shark);
    this._events.push({
      type: 'shark-spawned',
      sharkId: shark.id,
      questionId: shark.questionId,
      alpha: shark.alpha,
      answerCount: shark.answers.length,
      lane: shark.lane,
      travelMs: shark.travelMs
    });
    return { ok: true, sharkId: shark.id };
  },

  _changeHealth: function (delta) {
    var before = this.health;
    var next = before + Number(delta);
    if (!isFinite(next)) { next = before; }
    if (next < 0) { next = 0; }
    if (next > this.maxHealth) { next = this.maxHealth; }
    this.health = next;
    return this.health - before;
  },

  _enterGameOver: function () {
    if (this.status !== 'running' || this.health > 0) { return; }
    this.status = 'game-over';
    this._events.push({
      type: 'game-over',
      health: this.health,
      maxHealth: this.maxHealth,
      score: this.score,
      streak: this.streak
    });
  },

  // Resolve a typed word against active sharks. Returns a result object and
  // queues word-accepted/word-rejected/shark-solved events as appropriate.
  submitWord: function (rawWord) {
    var word = alphasharkNormalizeWord(rawWord);
    if (!word) {
      return { accepted: false, reason: 'empty', word: word };
    }
    if (this.status !== 'running') {
      return { accepted: false, reason: 'not-running', word: word };
    }

    var target = null;
    for (var i = 0; i < this.sharks.length; i++) {
      if (this.sharks[i].remaining.indexOf(word) !== -1) {
        target = this.sharks[i];
        break;
      }
    }

    if (!target) {
      var duplicate = false;
      for (var j = 0; j < this.sharks.length; j++) {
        if (this.sharks[j].typedAnswers.indexOf(word) !== -1) {
          duplicate = true;
          break;
        }
      }
      var reason = duplicate ? 'duplicate' : 'invalid';
      var matchedShark = null;
      if (!duplicate) {
        var wordAlpha = alphasharkAlphaOf(word);
        for (var k = 0; k < this.sharks.length; k++) {
          if (this.sharks[k].alpha === wordAlpha) {
            matchedShark = this.sharks[k];
            reason = 'wrong-answer';
            break;
          }
        }
      }
      var rejectedEvent = {
        type: 'word-rejected',
        word: word,
        reason: reason,
        health: this.health,
        maxHealth: this.maxHealth,
        healthDelta: 0
      };
      var rejectedResult = { accepted: false, reason: reason, word: word };
      if (matchedShark) {
        rejectedEvent.sharkId = matchedShark.id;
        rejectedEvent.alpha = matchedShark.alpha;
        rejectedResult.sharkId = matchedShark.id;
        rejectedResult.alpha = matchedShark.alpha;
      }
      if (reason === 'wrong-answer') {
        var wrongDelta = this._changeHealth(-this.config.wrongAnswerDamage);
        rejectedEvent.health = this.health;
        rejectedEvent.healthDelta = wrongDelta;
        rejectedResult.health = this.health;
      }
      this._events.push(rejectedEvent);
      this._enterGameOver();
      return rejectedResult;
    }

    var answerIndex = target.remaining.indexOf(word);
    target.remaining.splice(answerIndex, 1);
    target.typedAnswers.push(word);
    this.score += this.config.wordPoints;
    var answerHealthDelta = this._changeHealth(this.config.answerHeal);

    var remaining = target.remaining.length;
    var solved = remaining === 0;
    this._events.push({
      type: 'word-accepted',
      sharkId: target.id,
      questionId: target.questionId,
      alpha: target.alpha,
      word: word,
      remaining: remaining,
      totalSolutions: target.answers.length,
      solved: solved,
      score: this.score,
      health: this.health,
      maxHealth: this.maxHealth,
      healthDelta: answerHealthDelta
    });

    var result = {
      accepted: true,
      word: word,
      sharkId: target.id,
      remaining: remaining,
      solved: solved,
      score: this.score,
      streak: this.streak,
      health: this.health
    };

    if (solved) {
      target.state = 'solved';
      var activeIndex = this.sharks.indexOf(target);
      if (activeIndex !== -1) { this.sharks.splice(activeIndex, 1); }
      this.finished.push(target);

      this.streak += 1;
      this.score += target.alpha.length * target.alpha.length *
                     this.config.completionBonusPerLengthSquared +
                     this.config.streakBonus * this.streak;
      var solveHealthDelta = this._changeHealth(this.config.solveHeal);
      result.score = this.score;
      result.streak = this.streak;
      result.health = this.health;

      this._events.push({
        type: 'shark-solved',
        sharkId: target.id,
        questionId: target.questionId,
        alpha: target.alpha,
        answers: target.answers.slice(),
        typedAnswers: target.typedAnswers.slice(),
        remaining: remaining,
        totalSolutions: target.answers.length,
        score: this.score,
        streak: this.streak,
        health: this.health,
        maxHealth: this.maxHealth,
        healthDelta: solveHealthDelta
      });
    }

    return result;
  },

  // Advance active sharks by deltaMs of active game time. Reached sharks are
  // removed and emitted as misses; game-over is emitted once health reaches zero.
  tick: function (deltaMs) {
    if (this.status !== 'running') { return; }
    var dt = Number(deltaMs);
    if (!isFinite(dt) || dt <= 0) { return; }

    this.elapsedMs += dt;
    var reached = [];
    for (var i = 0; i < this.sharks.length; i++) {
      var shark = this.sharks[i];
      shark.elapsedMs += dt;
      shark.progress = Math.min(1, shark.elapsedMs / shark.travelMs);
      if (shark.elapsedMs >= shark.travelMs) {
        reached.push(shark);
      }
    }
    if (reached.length === 0) { return; }

    var reachedIds = Object.create(null);
    for (var r = 0; r < reached.length; r++) { reachedIds[reached[r].id] = true; }
    this.sharks = this.sharks.filter(function (shark) { return !reachedIds[shark.id]; });

    for (var m = 0; m < reached.length; m++) {
      var missed = reached[m];
      missed.state = 'missed';
      missed.progress = 1;
      this.finished.push(missed);
      var missHealthDelta = this._changeHealth(-this.config.missDamage);
      this.streak = 0;
      this._events.push({
        type: 'shark-missed',
        sharkId: missed.id,
        questionId: missed.questionId,
        alpha: missed.alpha,
        displayAlpha: missed.displayAlpha,
        answers: missed.answers.slice(),
        typedAnswers: missed.typedAnswers.slice(),
        remaining: missed.remaining.slice(),
        health: this.health,
        maxHealth: this.maxHealth,
        healthDelta: missHealthDelta,
        streak: this.streak
      });
    }

    this._enterGameOver();
  },

  // Remove and return all queued events since the last drain.
  drainEvents: function () {
    var events = this._events;
    this._events = [];
    return events;
  },

  // Return a detached copy of the current state for renderers/tests. Mutating
  // the snapshot cannot mutate the engine.
  getSnapshot: function () {
    var self = this;
    return {
      status: this.status,
      health: this.health,
      maxHealth: this.maxHealth,
      score: this.score,
      streak: this.streak,
      elapsedMs: this.elapsedMs,
      sharks: this.sharks.map(alphasharkCopyShark),
      finished: this.finished.map(function (shark) { return alphasharkCopyShark(shark); })
    };
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AlphasharkEngine: AlphasharkEngine };
}
