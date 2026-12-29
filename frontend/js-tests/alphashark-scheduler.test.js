// Alphashark workload-aware wave scheduler (#941).
const { test } = require('node:test');
const assert = require('node:assert');
const { AlphasharkEngine } = require('../html/js/alphasharkEngine.js');
const { AlphasharkScheduler } = require('../html/js/alphasharkScheduler.js');

function permutations(alpha, count) {
  const letters = alpha.split('');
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
  walk('', letters);
  return out;
}

function makeQuestion(alpha, solutionCount) {
  return { alpha: alpha, answers: permutations(alpha, solutionCount) };
}

function makeFakeAdapter(engine, questions, options) {
  options = options || {};
  return {
    engine: engine,
    allQuestions: questions.slice(),
    pool: [],
    eof: false,
    failNextWave: false,
    failNextSpawn: false,
    requestedSizes: [],
    spawnCalls: [],
    availableQuestions: function () { return this.pool.slice(); },
    isExhausted: function () {
      return !!options.exhausted ||
             (this.eof && this.pool.length === 0 &&
              engine.getSnapshot().sharks.length === 0);
    },
    requestWave: function (count) {
      this.requestedSizes.push(count);
      if (this.failNextWave) {
        this.failNextWave = false;
        return Promise.reject(new Error('offline'));
      }
      if (this.pool.length > 0) { return Promise.resolve(this.pool.slice()); }
      var batch = this.allQuestions.splice(0, count);
      this.pool = batch.slice();
      if (batch.length < count) { this.eof = true; }
      return Promise.resolve(this.pool.slice());
    },
    spawnShark: function (question, spawnOptions) {
      this.spawnCalls.push({ question: question, options: spawnOptions });
      if (this.failNextSpawn) {
        this.failNextSpawn = false;
        return { ok: false, reason: 'invalid-shark', events: [] };
      }
      var result = engine.spawnShark({
        questionId: question.alpha,
        alpha: question.alpha,
        answers: question.answers.slice(),
        lane: spawnOptions.lane,
        travelMs: spawnOptions.travelMs
      });
      var events = engine.drainEvents();
      if (result.ok) {
        var index = this.pool.indexOf(question);
        if (index !== -1) { this.pool.splice(index, 1); }
      }
      return {
        ok: result.ok,
        reason: result.reason,
        sharkId: result.sharkId,
        question: question,
        events: events
      };
    }
  };
}

function makeHarness(questions, options) {
  options = options || {};
  var engine = new AlphasharkEngine({ maxHealth: 9999 });
  engine.start();
  var adapter = makeFakeAdapter(engine, questions, options);
  var scheduler = new AlphasharkScheduler({
    engine: engine,
    adapter: adapter,
    random: options.random || function () { return 0; },
    config: options.config
  });
  return { engine: engine, adapter: adapter, scheduler: scheduler };
}

function solveAll(engine) {
  var snapshot = engine.getSnapshot();
  snapshot.sharks.forEach(function (shark) {
    shark.remaining.slice().forEach(function (word) { engine.submitWord(word); });
  });
}

async function completeWave(harness) {
  for (var i = 0; i < 100; i++) {
    var result = harness.scheduler.tick(100000);
    if (result.spawned) { solveAll(harness.engine); }
    if (result.waveComplete) { return result; }
  }
  throw new Error('wave did not complete');
}

test('workload, crossing time, wave sizes, and difficulty curves use the agreed defaults', function () {
  const cfg = AlphasharkScheduler.DEFAULT_CONFIG;
  assert.strictEqual(AlphasharkScheduler.waveSizeFor(1, cfg), 4);
  assert.strictEqual(AlphasharkScheduler.waveSizeFor(2, cfg), 6);
  assert.strictEqual(AlphasharkScheduler.waveSizeFor(5, cfg), 12);
  assert.strictEqual(AlphasharkScheduler.waveSizeFor(9, cfg), 20);
  assert.strictEqual(AlphasharkScheduler.waveSizeFor(50, cfg), 20);

  assert.strictEqual(AlphasharkScheduler.workloadFor(1, 6, cfg), 6);
  assert.strictEqual(AlphasharkScheduler.workloadFor(2, 6, cfg), 15);
  assert.strictEqual(AlphasharkScheduler.workloadFor(5, 6, cfg), 42);
  assert.strictEqual(AlphasharkScheduler.workloadFor(7, 6, cfg), 60);

  assert.strictEqual(AlphasharkScheduler.crossingTimeFor(6, 1.25, cfg), 18281);
  assert.strictEqual(AlphasharkScheduler.crossingTimeFor(15, 1.25, cfg), 23203);
  assert.ok(AlphasharkScheduler.crossingTimeFor(15, 1.25, cfg) >
            AlphasharkScheduler.crossingTimeFor(6, 1.25, cfg));

  const wave1 = AlphasharkScheduler.difficultyForWave(1, cfg);
  assert.strictEqual(wave1.maxWorkload, 36);
  assert.strictEqual(wave1.minBoardWorkload, 18);
  assert.strictEqual(wave1.preferredMaxSolutions, 2);
  assert.strictEqual(wave1.targetWorkload, 16);
  assert.strictEqual(wave1.spawnIntervalMs, 10000);
  assert.strictEqual(wave1.speedMultiplier, 1.25);
  assert.strictEqual(cfg.initialSpawnCount, 2);

  const wave4 = AlphasharkScheduler.difficultyForWave(4, cfg);
  assert.strictEqual(wave4.maxWorkload, 54);
  assert.strictEqual(wave4.minBoardWorkload, 30);
  assert.strictEqual(wave4.preferredMaxSolutions, 5);
  assert.strictEqual(wave4.targetWorkload, 37);
  assert.strictEqual(wave4.spawnIntervalMs, 8950);

  const late = AlphasharkScheduler.difficultyForWave(9, cfg);
  assert.strictEqual(late.maxWorkload, 84);
  assert.strictEqual(late.minBoardWorkload, 50);
  assert.strictEqual(late.spawnIntervalMs, 7200);
  assert.strictEqual(late.speedMultiplier, cfg.minSpeedMultiplier);
  const wave20 = AlphasharkScheduler.difficultyForWave(20, cfg);
  assert.strictEqual(wave20.spawnIntervalMs, 3350);
  const capped = AlphasharkScheduler.difficultyForWave(30, cfg);
  assert.strictEqual(capped.spawnIntervalMs, cfg.minSpawnIntervalMs);
  assert.strictEqual(capped.maxWorkload, cfg.maxWorkload);
  assert.strictEqual(capped.minBoardWorkload, cfg.maxMinBoardWorkload);
  assert.strictEqual(cfg.maxWaves, 25);
});

test('swim, spawn, and workload preference factors scale the scheduler curves', function () {
  const cfg = AlphasharkScheduler.DEFAULT_CONFIG;
  assert.strictEqual(cfg.swimSpeedFactor, 1);
  assert.strictEqual(cfg.spawnSpeedFactor, 1);
  assert.strictEqual(cfg.workloadFactor, 1);
  assert.strictEqual(AlphasharkScheduler.mergeConfig({ swimSpeedFactor: 0 }).swimSpeedFactor, 1);

  const slowSwim = Object.assign({}, cfg, { swimSpeedFactor: 0.6 });
  const fastSwim = Object.assign({}, cfg, { swimSpeedFactor: 1.4 });
  assert.strictEqual(AlphasharkScheduler.crossingTimeFor(6, 1.25, cfg), 18281);
  assert.strictEqual(AlphasharkScheduler.crossingTimeFor(6, 1.25, slowSwim), 30469);
  assert.strictEqual(AlphasharkScheduler.crossingTimeFor(6, 1.25, fastSwim), 13058);

  const slowSpawn = AlphasharkScheduler.difficultyForWave(
    1, Object.assign({}, cfg, { spawnSpeedFactor: 0.6 }));
  assert.strictEqual(slowSpawn.spawnIntervalMs, 16667);
  assert.strictEqual(slowSpawn.lowWorkloadPauseMs, 11667);
  assert.strictEqual(slowSpawn.emptyBoardPauseMs, 1667);
  const fastSpawn = AlphasharkScheduler.difficultyForWave(
    1, Object.assign({}, cfg, { spawnSpeedFactor: 1.4 }));
  assert.strictEqual(fastSpawn.spawnIntervalMs, 7143);
  assert.strictEqual(fastSpawn.lowWorkloadPauseMs, 5000);
  assert.strictEqual(fastSpawn.emptyBoardPauseMs, 714);

  const lowWork = AlphasharkScheduler.difficultyForWave(
    1, Object.assign({}, cfg, { workloadFactor: 0.6 }));
  assert.strictEqual(lowWork.maxWorkload, 22);
  assert.strictEqual(lowWork.minBoardWorkload, 11);
  assert.strictEqual(lowWork.targetWorkload, 10);
  const highWork = AlphasharkScheduler.difficultyForWave(
    1, Object.assign({}, cfg, { workloadFactor: 1.4 }));
  assert.strictEqual(highWork.maxWorkload, 50);
  assert.strictEqual(highWork.minBoardWorkload, 25);
  assert.strictEqual(highWork.targetWorkload, 22);
});

test('spawn speed factor scales the cooldown pause clamps', async function () {
  const harness = makeHarness([
    makeQuestion('ABCDEF', 1),
    makeQuestion('GHIJKL', 1)
  ], { config: { initialSpawnCount: 0, baseMinBoardWorkload: 0, spawnSpeedFactor: 1.4 } });
  await harness.scheduler.beginNextWave();
  assert.strictEqual(harness.scheduler.tick(0).spawned.ok, true);
  assert.strictEqual(harness.scheduler.cooldownMs, 7143);

  solveAll(harness.engine);
  const shortPause = harness.scheduler.tick(1);
  assert.strictEqual(shortPause.reason, 'cooldown');
  assert.strictEqual(harness.scheduler.cooldownMs, 714);
  assert.strictEqual(harness.scheduler.tick(713).spawned, null);
  assert.strictEqual(harness.scheduler.tick(1).spawned.ok, true);
});

test('maxWaves ends the run as a victory without requesting another wave', async function () {
  const harness = makeHarness([
    makeQuestion('ABCDEF', 1),
    makeQuestion('GHIJKL', 1),
    makeQuestion('MNOPQR', 1)
  ], {
    config: { waveBaseSize: 1, waveSizeGrowth: 0, maxWaveSize: 1, maxWaves: 2 }
  });

  await harness.scheduler.beginNextWave();
  const first = await completeWave(harness);
  assert.strictEqual(first.waveComplete, true);
  assert.strictEqual(first.done, false);
  assert.strictEqual(first.wave, 1);

  const wave2 = await harness.scheduler.beginNextWave();
  assert.strictEqual(wave2.started, true);
  assert.strictEqual(wave2.wave, 2);
  const second = await completeWave(harness);
  assert.strictEqual(second.waveComplete, true);
  assert.strictEqual(second.done, true);
  assert.strictEqual(second.reason, 'victory');
  assert.strictEqual(second.completionReason, 'victory');
  assert.strictEqual(harness.scheduler.complete, true);
  assert.strictEqual(harness.scheduler.completionReason, 'victory');
  assert.deepStrictEqual(harness.adapter.requestedSizes, [1, 1]);
  assert.strictEqual(harness.adapter.allQuestions.length, 1, 'no wave 3 request');

  const after = harness.scheduler.tick(0);
  assert.strictEqual(after.done, true);
  assert.strictEqual(after.reason, 'done');
});

test('loads one locked wave at a time and progresses 4 -> 6 questions', async function () {
  // Use distinct sorted alphagrams so the engine treats them as separate sharks.
  const alphabet = ['ABCDEF', 'ABCDFG', 'ABCDEG', 'ABCEFG', 'ABCEFH', 'ABCFGH',
                    'ABDEFG', 'ABDEGH', 'ABEFGH', 'ACDEFG', 'ACDEGH', 'ACEFGH'];
  const waveQuestions = alphabet.map(function (alpha) {
    return makeQuestion(alpha, 1);
  });
  const harness = makeHarness(waveQuestions);

  const wave1 = await harness.scheduler.beginNextWave();
  assert.strictEqual(wave1.ok, true);
  assert.strictEqual(wave1.started, true);
  assert.strictEqual(wave1.wave, 1);
  assert.strictEqual(wave1.questions.length, 4);
  assert.deepStrictEqual(harness.adapter.requestedSizes, [4]);

  const same = await harness.scheduler.beginNextWave();
  assert.strictEqual(same.started, false, 'existing wave is not reloaded');
  assert.deepStrictEqual(harness.adapter.requestedSizes, [4]);

  const completed = await completeWave(harness);
  assert.strictEqual(completed.waveComplete, true);
  assert.strictEqual(completed.wave, 1);
  assert.strictEqual(harness.scheduler.waveActive, false);

  const wave2 = await harness.scheduler.beginNextWave();
  assert.strictEqual(wave2.started, true);
  assert.strictEqual(wave2.wave, 2);
  assert.strictEqual(wave2.questions.length, 6);
  assert.deepStrictEqual(harness.adapter.requestedSizes, [4, 6]);
});

test('early waves prefer lower-work sharks and scale crossing time by workload', function () {
  const low = makeHarness([makeQuestion('ABCDEF', 1)]);
  const medium = makeHarness([makeQuestion('ABCDEF', 2)]);

  return Promise.all([low.scheduler.beginNextWave(), medium.scheduler.beginNextWave()])
    .then(function () {
      const a = low.scheduler.tick(0);
      const b = medium.scheduler.tick(0);
      assert.strictEqual(a.spawned.ok, true);
      assert.strictEqual(b.spawned.ok, true);
      assert.ok(b.travelMs > a.travelMs * 1.25 &&
                b.travelMs - a.travelMs > 3000,
                'two-solution shark gets materially more time');
      assert.strictEqual(a.travelMs, 18281);
      assert.strictEqual(b.travelMs, 23203);
    });
});

test('wave-1 selection targets the higher workload and opens with a pair', async function () {
  const harness = makeHarness([
    makeQuestion('ABCDEF', 2),
    makeQuestion('GHIJKL', 1),
    makeQuestion('MNOPQR', 3)
  ]);
  await harness.scheduler.beginNextWave();
  const first = harness.scheduler.tick(0);
  assert.strictEqual(first.spawned.ok, true);
  assert.strictEqual(first.spawned.question.alpha, 'ABCDEF');
  assert.strictEqual(first.workload, 15);
  assert.strictEqual(first.travelMs, 23203);
  assert.strictEqual(harness.scheduler.cooldownMs, 0,
                     'second opening shark is allowed immediately');

  const second = harness.scheduler.tick(0);
  assert.strictEqual(second.spawned.ok, true);
  assert.strictEqual(second.spawned.question.alpha, 'GHIJKL');
  assert.ok(harness.scheduler.cooldownMs > 0,
            'normal cooldown resumes after the opening pair');
});

test('EOPRST is delayed until the board clears, then gets a solo full-time crossing', async function () {
  const eoprst = makeQuestion('EOPRST', 7);
  const easy = makeQuestion('ABCDEF', 1);
  const harness = makeHarness([eoprst, easy]);

  await harness.scheduler.beginNextWave();
  const first = harness.scheduler.tick(0);
  assert.strictEqual(first.spawned.question.alpha, 'ABCDEF');

  const whileBusy = harness.scheduler.tick(100000);
  assert.strictEqual(whileBusy.spawned, null);
  assert.strictEqual(whileBusy.reason, 'no-space');

  solveAll(harness.engine);
  const solo = harness.scheduler.tick(0);
  assert.strictEqual(solo.spawned.ok, true);
  assert.strictEqual(solo.spawned.question.alpha, 'EOPRST');
  assert.strictEqual(solo.workload, 60);
  assert.strictEqual(solo.travelMs, 47813);

  solveAll(harness.engine);
  const done = harness.scheduler.tick(0);
  assert.strictEqual(done.waveComplete, true);
  assert.strictEqual(done.done, true, 'short final wave is exhausted');
});

test('a pool containing only a hard question still spawns it without deadlock', async function () {
  const harness = makeHarness([makeQuestion('EOPRST', 7)]);
  const loaded = await harness.scheduler.beginNextWave();
  assert.strictEqual(loaded.questions.length, 1);
  const spawned = harness.scheduler.tick(0);
  assert.strictEqual(spawned.spawned.ok, true);
  assert.strictEqual(spawned.reason, 'spawned');
  assert.strictEqual(spawned.workload, 60);
  assert.ok(spawned.travelMs >= 30000);
  assert.strictEqual(harness.engine.getSnapshot().sharks.length, 1);
});

test('concurrent workload is capped and partial progress frees capacity', async function () {
  const questions = [
    makeQuestion('ABCDEF', 2),
    makeQuestion('ABCDEG', 2),
    makeQuestion('ABCDEH', 2),
    makeQuestion('ABCDEI', 2)
  ];
  const harness = makeHarness(questions);
  await harness.scheduler.beginNextWave();

  assert.strictEqual(harness.scheduler.tick(0).spawned.ok, true);
  assert.strictEqual(harness.scheduler.tick(0).spawned.ok, true);
  assert.strictEqual(harness.engine.getSnapshot().sharks.length, 2);
  assert.strictEqual(harness.scheduler.cooldownMs, 10000);

  const blocked = harness.scheduler.tick(100000);
  assert.strictEqual(blocked.spawned, null);
  assert.strictEqual(blocked.reason, 'no-space');
  assert.strictEqual(harness.engine.getSnapshot().sharks.length, 2);

  const lanes = harness.engine.getSnapshot().sharks.map(function (shark) { return shark.lane; });
  assert.deepStrictEqual(lanes, [0, 1]);
  const blockedWorkload = harness.engine.getSnapshot().sharks.reduce(function (sum, shark) {
    return sum + AlphasharkScheduler.workloadFor(shark.remaining.length, shark.alpha.length);
  }, 0);
  assert.strictEqual(blockedWorkload, 30);

  const partial = harness.engine.getSnapshot().sharks[0];
  harness.engine.submitWord(partial.remaining[0]);
  const afterFree = harness.scheduler.tick(0);
  assert.strictEqual(afterFree.spawned.ok, true);
  assert.strictEqual(afterFree.spawned.question.alpha, 'ABCDEH');
  assert.strictEqual(afterFree.workload, 15);
  const finalLanes = harness.engine.getSnapshot().sharks.map(function (shark) { return shark.lane; });
  assert.strictEqual(new Set(finalLanes).size, finalLanes.length, 'lanes stay unique');
});

test('a duplicate active alphagram is not spawned a second time', async function () {
  const duplicate = makeQuestion('ABCDEF', 1);
  const harness = makeHarness([duplicate, duplicate]);
  await harness.scheduler.beginNextWave();

  const first = harness.scheduler.tick(0);
  assert.strictEqual(first.spawned.ok, true);
  assert.strictEqual(first.spawned.question.alpha, 'ABCDEF');

  const blocked = harness.scheduler.tick(100000);
  assert.strictEqual(blocked.spawned, null);
  assert.strictEqual(blocked.reason, 'no-candidate');

  solveAll(harness.engine);
  const second = harness.scheduler.tick(0);
  assert.strictEqual(second.spawned.ok, true);
  assert.strictEqual(second.spawned.question.alpha, 'ABCDEF');
});

test('clearing the board shortens the remaining cooldown to a short pause', async function () {
  const harness = makeHarness([
    makeQuestion('ABCDEF', 1),
    makeQuestion('GHIJKL', 1)
  ], { config: { initialSpawnCount: 0, baseMinBoardWorkload: 0 } });
  await harness.scheduler.beginNextWave();
  assert.strictEqual(harness.scheduler.tick(0).spawned.ok, true);
  assert.strictEqual(harness.scheduler.cooldownMs, 10000);

  // While the shark is still active the full spawn interval remains.
  assert.strictEqual(harness.scheduler.tick(16).spawned, null);
  assert.strictEqual(harness.scheduler.cooldownMs, 9984);

  solveAll(harness.engine);
  const shortPause = harness.scheduler.tick(16);
  assert.strictEqual(shortPause.spawned, null);
  assert.strictEqual(shortPause.reason, 'cooldown');
  assert.strictEqual(harness.scheduler.cooldownMs,
                     harness.scheduler.config.emptyBoardPauseMs);

  assert.strictEqual(harness.scheduler.tick(999).spawned, null);
  assert.strictEqual(harness.scheduler.cooldownMs, 1);
  assert.strictEqual(harness.scheduler.tick(1).spawned.ok, true);
});

test('below-minimum board workload shortens the cooldown toward the target floor',
  async function () {
    const harness = makeHarness([
      makeQuestion('ABCDEF', 1),
      makeQuestion('ABCDEG', 1),
      makeQuestion('ABCDEH', 1)
    ]);
    await harness.scheduler.beginNextWave();
    assert.strictEqual(harness.scheduler.tick(0).spawned.ok, true);
    assert.strictEqual(harness.scheduler.tick(0).spawned.ok, true);
    assert.strictEqual(harness.engine.getSnapshot().sharks.length, 2);
    assert.strictEqual(harness.scheduler.cooldownMs, 10000);

    // 2 one-solution sharks = 12 workload, below wave 1's 18-work floor.
    const shortened = harness.scheduler.tick(16);
    assert.strictEqual(shortened.spawned, null);
    assert.strictEqual(shortened.reason, 'cooldown');
    assert.strictEqual(harness.scheduler.cooldownMs,
                       harness.scheduler.config.lowWorkloadPauseMs);
    const pause = harness.scheduler.config.lowWorkloadPauseMs;
    assert.strictEqual(harness.scheduler.tick(pause - 1).spawned, null);
    const third = harness.scheduler.tick(1);
    assert.strictEqual(third.spawned.ok, true);
    assert.strictEqual(harness.engine.getSnapshot().sharks.length, 3);
  });

test('pause freezes the spawn cooldown and resumes without losing the wave', async function () {
  const harness = makeHarness([
    makeQuestion('ABCDEF', 1),
    makeQuestion('GHIJKL', 1)
  ], { config: { initialSpawnCount: 0 } });
  await harness.scheduler.beginNextWave();
  assert.strictEqual(harness.scheduler.tick(0).spawned.ok, true);
  assert.strictEqual(harness.scheduler.cooldownMs, 10000);

  harness.engine.pause();
  const paused = harness.scheduler.tick(100000);
  assert.strictEqual(paused.spawned, null);
  assert.strictEqual(paused.reason, 'inactive');
  assert.strictEqual(harness.scheduler.cooldownMs, 10000);

  harness.engine.resume();
  assert.strictEqual(harness.scheduler.tick(9999).spawned, null);
  assert.strictEqual(harness.scheduler.cooldownMs, 1);
  assert.strictEqual(harness.scheduler.tick(1).spawned.ok, true);
});

test('a failed wave request stays retryable and an empty pool waits', async function () {
  const harness = makeHarness([makeQuestion('ABCDEF', 1)]);
  harness.adapter.failNextWave = true;

  const failed = await harness.scheduler.beginNextWave();
  assert.strictEqual(failed.ok, false);
  assert.strictEqual(failed.wave, 0);
  assert.strictEqual(harness.scheduler.waveActive, false);
  assert.ok(harness.scheduler.lastError);

  harness.adapter.allQuestions = [];
  harness.adapter.isExhausted = function () { return false; };
  const empty = await harness.scheduler.beginNextWave();
  assert.strictEqual(empty.ok, true);
  assert.strictEqual(empty.started, false);
  assert.strictEqual(empty.reason, 'empty-pool');
  assert.strictEqual(harness.scheduler.complete, false);

  harness.adapter.allQuestions = [makeQuestion('ABCDEF', 1)];
  const loaded = await harness.scheduler.beginNextWave();
  assert.strictEqual(loaded.started, true);
  assert.strictEqual(loaded.wave, 1);
  assert.strictEqual(loaded.questions.length, 1);
});

test('an invalid spawn is removed from the wave and the next question can spawn', async function () {
  const harness = makeHarness([
    makeQuestion('ABCDEF', 1),
    makeQuestion('GHIJKL', 1)
  ]);
  await harness.scheduler.beginNextWave();
  harness.adapter.failNextSpawn = true;

  const failed = harness.scheduler.tick(0);
  assert.strictEqual(failed.spawned, null);
  assert.strictEqual(failed.reason, 'spawn-failed');
  assert.strictEqual(harness.scheduler.cooldownMs, 0);

  const next = harness.scheduler.tick(0);
  assert.strictEqual(next.spawned.ok, true);
  assert.strictEqual(next.spawned.question.alpha, 'GHIJKL');
});

test('lane choice uses the injected random source deterministically', async function () {
  const many = ['ABCDEF', 'ABCDEG', 'ABCDEH', 'ABCDEI'].map(function (alpha) {
    return makeQuestion(alpha, 1);
  });
  const harness = makeHarness(many, {
    random: function () { return 0.99; },
    config: { baseMaxWorkload: 30 }
  });
  await harness.scheduler.beginNextWave();
  assert.strictEqual(harness.scheduler.tick(0).lane, 3);
  assert.strictEqual(harness.scheduler.tick(100000).lane, 2);
  assert.strictEqual(harness.scheduler.tick(100000).lane, 1);
  assert.strictEqual(harness.scheduler.tick(100000).lane, 0);
});
