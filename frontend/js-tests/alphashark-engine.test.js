// Alphashark pure game-rules engine (#938).
const { test } = require('node:test');
const assert = require('node:assert');
const { AlphasharkEngine } = require('../html/js/alphasharkEngine.js');

function eventsOfType(events, type) {
  return events.filter(function (event) { return event.type === type; });
}

test('spawning is gated on running and rejects malformed or duplicate sharks', function () {
  const engine = new AlphasharkEngine();

  assert.strictEqual(engine.status, 'ready');
  assert.deepStrictEqual(
    engine.spawnShark({ questionId: 1, alpha: 'AB', answers: ['AB'], travelMs: 1000 }),
    { ok: false, reason: 'not-running' }
  );
  assert.strictEqual(engine.start(), true);

  const spawned = engine.spawnShark({
    questionId: 7,
    alpha: 'EOPRST',
    answers: ['POSTER', 'PRESTO'],
    lane: 1,
    travelMs: 10000
  });
  assert.deepStrictEqual(spawned, { ok: true, sharkId: 1 });

  assert.strictEqual(engine.spawnShark({
    questionId: 8,
    alpha: 'EOPRST',
    answers: ['POSTER'],
    lane: 0,
    travelMs: 10000
  }).reason, 'duplicate-alphagram');

  assert.strictEqual(engine.spawnShark({
    questionId: 9,
    alpha: 'ABC',
    answers: ['XYZ'],
    travelMs: 10000
  }).reason, 'invalid-shark');

  assert.strictEqual(engine.spawnShark({
    questionId: 10,
    alpha: 'ABC',
    answers: ['CAB'],
    travelMs: 0
  }).reason, 'invalid-shark');

  assert.strictEqual(engine.spawnShark({
    questionId: 11,
    alpha: 'ABC',
    answers: ['CAB'],
    lane: -1,
    travelMs: 10000
  }).reason, 'invalid-shark');
});

test('displayAlpha keeps the preferred order without changing canonical alpha', function () {
  const engine = new AlphasharkEngine();
  engine.start();
  engine.spawnShark({
    questionId: 'preferred',
    alpha: 'ABCDEG',
    displayAlpha: ' aebcdg ',
    answers: ['ABCDEG'],
    lane: 0,
    travelMs: 1000
  });
  engine.spawnShark({
    questionId: 'default',
    alpha: 'FGH',
    answers: ['FGH'],
    lane: 1,
    travelMs: 1000
  });

  let snapshot = engine.getSnapshot();
  assert.strictEqual(snapshot.sharks[0].alpha, 'ABCDEG');
  assert.strictEqual(snapshot.sharks[0].displayAlpha, 'AEBCDG');
  assert.strictEqual(snapshot.sharks[1].alpha, 'FGH');
  assert.strictEqual(snapshot.sharks[1].displayAlpha, 'FGH');

  assert.strictEqual(engine.submitWord('ABCDEG').accepted, true);
  snapshot = engine.getSnapshot();
  assert.strictEqual(snapshot.finished[0].alpha, 'ABCDEG');
  assert.strictEqual(snapshot.finished[0].displayAlpha, 'AEBCDG');
});

test('a shark requires every solution and reports partial and duplicate words', function () {
  const engine = new AlphasharkEngine();
  engine.start();
  engine.spawnShark({
    questionId: 'q1',
    alpha: 'EOPRST',
    answers: ['POSTER', 'PRESTO', 'REPOTS'],
    lane: 2,
    travelMs: 10000
  });
  engine.drainEvents();

  let result = engine.submitWord(' poster ');
  assert.strictEqual(result.accepted, true);
  assert.strictEqual(result.solved, false);
  assert.strictEqual(result.remaining, 2);
  assert.strictEqual(result.score, 10);
  assert.strictEqual(result.word, 'POSTER');

  let snapshot = engine.getSnapshot();
  assert.strictEqual(snapshot.sharks.length, 1);
  assert.deepStrictEqual(snapshot.sharks[0].typedAnswers, ['POSTER']);
  assert.deepStrictEqual(snapshot.sharks[0].remaining, ['PRESTO', 'REPOTS']);

  result = engine.submitWord('POSTER');
  assert.deepStrictEqual(result, { accepted: false, reason: 'duplicate', word: 'POSTER' });
  result = engine.submitWord('NOPE');
  assert.deepStrictEqual(result, { accepted: false, reason: 'invalid', word: 'NOPE' });
  result = engine.submitWord('   ');
  assert.deepStrictEqual(result, { accepted: false, reason: 'empty', word: '' });

  result = engine.submitWord('PRESTO');
  assert.strictEqual(result.accepted, true);
  assert.strictEqual(result.solved, false);
  assert.strictEqual(result.remaining, 1);
  assert.strictEqual(result.score, 20);

  result = engine.submitWord('REPOTS');
  assert.strictEqual(result.accepted, true);
  assert.strictEqual(result.solved, true);
  assert.strictEqual(result.remaining, 0);
  assert.strictEqual(result.score, 71); // 3 * 10 words + 6² completion + 1 * 5 streak
  assert.strictEqual(result.streak, 1);

  snapshot = engine.getSnapshot();
  assert.strictEqual(snapshot.sharks.length, 0);
  assert.strictEqual(snapshot.finished.length, 1);
  assert.strictEqual(snapshot.finished[0].state, 'solved');
  assert.deepStrictEqual(snapshot.finished[0].remaining, []);
  assert.deepStrictEqual(snapshot.finished[0].typedAnswers, ['POSTER', 'PRESTO', 'REPOTS']);

  const events = engine.drainEvents();
  assert.deepStrictEqual(events.map(function (event) { return event.type; }), [
    'word-accepted',
    'word-rejected',
    'word-rejected',
    'word-accepted',
    'word-accepted',
    'shark-solved'
  ]);
  assert.strictEqual(events[1].reason, 'duplicate');
  assert.strictEqual(events[2].reason, 'invalid');
  assert.strictEqual(events[5].totalSolutions, 3);
  assert.deepStrictEqual(engine.drainEvents(), []);
});

test('a matching alphagram that is not a solution is reported as a wrong answer', function () {
  const engine = new AlphasharkEngine();
  engine.start();
  engine.spawnShark({
    questionId: 'q1',
    alpha: 'EOPRST',
    answers: ['POSTER', 'PRESTO'],
    lane: 0,
    travelMs: 10000
  });
  engine.drainEvents();

  const result = engine.submitWord('STOPER');
  assert.deepStrictEqual(result, {
    accepted: false,
    reason: 'wrong-answer',
    word: 'STOPER',
    sharkId: 1,
    alpha: 'EOPRST'
  });
  assert.deepStrictEqual(engine.drainEvents(), [{
    type: 'word-rejected',
    word: 'STOPER',
    reason: 'wrong-answer',
    sharkId: 1,
    alpha: 'EOPRST'
  }]);

  const snapshot = engine.getSnapshot();
  assert.deepStrictEqual(snapshot.sharks[0].remaining, ['POSTER', 'PRESTO']);
  assert.deepStrictEqual(snapshot.sharks[0].typedAnswers, []);
  assert.strictEqual(snapshot.score, 0);

  assert.deepStrictEqual(engine.submitWord('NOPE'), {
    accepted: false,
    reason: 'invalid',
    word: 'NOPE'
  });
});

test('a typed solution targets the shark whose remaining answers contain it', function () {
  const engine = new AlphasharkEngine();
  engine.start();
  const first = engine.spawnShark({
    questionId: 'one', alpha: 'AB', answers: ['AB', 'BA'], lane: 0, travelMs: 1000
  });
  const second = engine.spawnShark({
    questionId: 'two', alpha: 'CD', answers: ['CD', 'DC'], lane: 1, travelMs: 1000
  });

  let result = engine.submitWord('BA');
  assert.strictEqual(result.sharkId, first.sharkId);
  assert.strictEqual(result.remaining, 1);

  result = engine.submitWord('DC');
  assert.strictEqual(result.sharkId, second.sharkId);
  assert.strictEqual(result.remaining, 1);

  const snapshot = engine.getSnapshot();
  assert.deepStrictEqual(snapshot.sharks.map(function (shark) { return shark.remaining; }),
                         [['AB'], ['CD']]);
});

test('reaching the player emits each miss once and game-over once at zero lives', function () {
  const engine = new AlphasharkEngine({ lives: 2 });
  engine.start();
  engine.spawnShark({
    questionId: 'a', alpha: 'AB', answers: ['AB', 'BA'], lane: 0, travelMs: 1000
  });
  engine.spawnShark({
    questionId: 'b', alpha: 'CD', answers: ['CD', 'DC'], lane: 1, travelMs: 1000
  });
  engine.spawnShark({
    questionId: 'c', alpha: 'EF', answers: ['EF', 'FE'], lane: 2, travelMs: 2000
  });
  engine.submitWord('AB');
  engine.submitWord('CD');
  engine.drainEvents();

  engine.tick(999);
  assert.strictEqual(engine.status, 'running');
  assert.strictEqual(engine.lives, 2);
  assert.deepStrictEqual(engine.drainEvents(), []);

  engine.tick(1);
  const events = engine.drainEvents();
  assert.deepStrictEqual(events.map(function (event) { return event.type; }),
                         ['shark-missed', 'shark-missed', 'game-over']);
  const missed = eventsOfType(events, 'shark-missed');
  assert.deepStrictEqual(missed[0].remaining, ['BA']);
  assert.deepStrictEqual(missed[0].typedAnswers, ['AB']);
  assert.deepStrictEqual(missed[1].remaining, ['DC']);
  assert.strictEqual(missed[0].lives, 1);
  assert.strictEqual(missed[1].lives, 0);
  assert.strictEqual(events[2].lives, 0);
  assert.strictEqual(events[2].score, 20);

  const snapshot = engine.getSnapshot();
  assert.strictEqual(snapshot.status, 'game-over');
  assert.strictEqual(snapshot.lives, 0);
  assert.strictEqual(snapshot.streak, 0);
  assert.strictEqual(snapshot.sharks.length, 1);
  assert.strictEqual(snapshot.sharks[0].questionId, 'c');
  assert.strictEqual(snapshot.finished.length, 2);
  assert.deepStrictEqual(snapshot.finished.map(function (shark) { return shark.state; }),
                         ['missed', 'missed']);

  const progressAtGameOver = snapshot.sharks[0].progress;
  engine.tick(1000);
  assert.strictEqual(engine.getSnapshot().sharks[0].progress, progressAtGameOver);
  assert.deepStrictEqual(engine.drainEvents(), []);
  assert.deepStrictEqual(engine.submitWord('FE'),
                         { accepted: false, reason: 'not-running', word: 'FE' });
});

test('pause freezes movement and reset clears the game', function () {
  const engine = new AlphasharkEngine({ lives: 1 });
  engine.start();
  engine.spawnShark({
    questionId: 'a', alpha: 'AB', answers: ['AB'], lane: 0, travelMs: 1000
  });

  engine.tick(400);
  assert.strictEqual(engine.getSnapshot().sharks[0].progress, 0.4);
  assert.strictEqual(engine.pause(), true);
  assert.strictEqual(engine.status, 'paused');
  engine.tick(1000);
  assert.strictEqual(engine.getSnapshot().sharks[0].progress, 0.4);
  assert.strictEqual(engine.pause(), false);

  assert.strictEqual(engine.resume(), true);
  engine.tick(600);
  assert.strictEqual(engine.status, 'game-over');
  assert.strictEqual(engine.lives, 0);

  engine.reset();
  assert.strictEqual(engine.status, 'ready');
  assert.strictEqual(engine.lives, 1);
  assert.strictEqual(engine.score, 0);
  assert.strictEqual(engine.streak, 0);
  assert.deepStrictEqual(engine.getSnapshot().sharks, []);
  assert.deepStrictEqual(engine.getSnapshot().finished, []);
  assert.deepStrictEqual(engine.drainEvents(), []);

  assert.strictEqual(engine.start(), true);
  assert.strictEqual(engine.end(), true);
  assert.strictEqual(engine.status, 'ended');
  assert.strictEqual(engine.end(), false);
  assert.strictEqual(engine.submitWord('AB').reason, 'not-running');
});

test('score and streak rewards accumulate and reset on a miss', function () {
  const engine = new AlphasharkEngine({
    lives: 3,
    wordPoints: 10,
    completionBonusPerLengthSquared: 1,
    streakBonus: 5
  });
  engine.start();
  engine.spawnShark({
    questionId: 'a', alpha: 'AB', answers: ['AB', 'BA'], lane: 0, travelMs: 1000
  });
  engine.spawnShark({
    questionId: 'b', alpha: 'CD', answers: ['CD'], lane: 1, travelMs: 1000
  });
  engine.spawnShark({
    questionId: 'c', alpha: 'EF', answers: ['EF'], lane: 2, travelMs: 1000
  });

  assert.strictEqual(engine.submitWord('AB').score, 10);
  let result = engine.submitWord('BA');
  assert.strictEqual(result.score, 29); // 2 * 10 words + 2² completion + 5 streak
  assert.strictEqual(result.streak, 1);

  result = engine.submitWord('CD');
  assert.strictEqual(result.score, 53); // + 10 word + 2² completion + 2 * 5 streak
  assert.strictEqual(result.streak, 2);

  engine.tick(1000);
  assert.strictEqual(engine.lives, 2);
  assert.strictEqual(engine.streak, 0);
  assert.strictEqual(engine.score, 53);
});

test('awards an extra life at each 5000-point threshold', function () {
  const engine = new AlphasharkEngine({
    lives: 2,
    wordPoints: 5000,
    completionBonusPerLengthSquared: 1,
    streakBonus: 0,
    extraLifeScoreInterval: 5000
  });
  engine.start();
  engine.spawnShark({
    questionId: 'a', alpha: 'AB', answers: ['AB'], lane: 0, travelMs: 1000
  });
  let result = engine.submitWord('AB');
  assert.strictEqual(result.score, 5004);
  assert.strictEqual(engine.lives, 3, 'crossing 5000 awards an extra life');

  engine.spawnShark({
    questionId: 'b', alpha: 'CD', answers: ['CD'], lane: 1, travelMs: 1000
  });
  result = engine.submitWord('CD');
  assert.strictEqual(result.score, 10008);
  assert.strictEqual(engine.lives, 4, 'crossing 10000 awards another life');

  engine.spawnShark({
    questionId: 'c', alpha: 'EF', answers: ['EF'], lane: 2, travelMs: 1000
  });
  engine.tick(1000);
  assert.strictEqual(engine.lives, 3, 'a miss still consumes one life');

  engine.reset();
  assert.strictEqual(engine.lives, 2);
  assert.strictEqual(engine.score, 0);

  const normal = new AlphasharkEngine();
  assert.strictEqual(normal.config.extraLifeScoreInterval, 5000);
  normal.start();
  normal.spawnShark({
    questionId: 'n', alpha: 'AB', answers: ['AB'], lane: 0, travelMs: 1000
  });
  normal.submitWord('AB');
  assert.strictEqual(normal.lives, 3, 'small scores do not award extra lives');

  const disabled = new AlphasharkEngine({
    lives: 3, wordPoints: 10000, extraLifeScoreInterval: 0
  });
  disabled.start();
  disabled.spawnShark({
    questionId: 'd', alpha: 'AB', answers: ['AB'], lane: 0, travelMs: 1000
  });
  disabled.submitWord('AB');
  assert.strictEqual(disabled.lives, 3, 'an interval of 0 disables extra lives');
});

test('snapshots are detached from the live game state', function () {
  const engine = new AlphasharkEngine();
  engine.start();
  engine.spawnShark({
    questionId: 'a', alpha: 'AB', answers: ['AB', 'BA'], lane: 0, travelMs: 1000
  });
  const snapshot = engine.getSnapshot();
  snapshot.sharks[0].remaining.length = 0;
  snapshot.sharks[0].state = 'solved';
  snapshot.sharks.push({ id: 999 });

  const live = engine.getSnapshot();
  assert.strictEqual(live.sharks.length, 1);
  assert.deepStrictEqual(live.sharks[0].remaining, ['AB', 'BA']);
  assert.strictEqual(live.sharks[0].state, 'swimming');
});
