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
  assert.strictEqual(events[5].remaining, 0);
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
    alpha: 'EOPRST',
    health: 98
  });
  assert.deepStrictEqual(engine.drainEvents(), [{
    type: 'word-rejected',
    word: 'STOPER',
    reason: 'wrong-answer',
    sharkId: 1,
    alpha: 'EOPRST',
    health: 98,
    maxHealth: 100,
    healthDelta: -2
  }]);

  const snapshot = engine.getSnapshot();
  assert.deepStrictEqual(snapshot.sharks[0].remaining, ['POSTER', 'PRESTO']);
  assert.deepStrictEqual(snapshot.sharks[0].typedAnswers, []);
  assert.strictEqual(snapshot.score, 0);
  assert.strictEqual(snapshot.health, 98);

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

test('reaching the player emits each miss once and game-over once at zero health', function () {
  const engine = new AlphasharkEngine({ maxHealth: 48 });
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
  assert.strictEqual(engine.health, 48);
  assert.deepStrictEqual(engine.drainEvents(), []);

  engine.tick(1);
  const events = engine.drainEvents();
  assert.deepStrictEqual(events.map(function (event) { return event.type; }),
                         ['shark-missed', 'shark-missed', 'game-over']);
  const missed = eventsOfType(events, 'shark-missed');
  assert.deepStrictEqual(missed[0].remaining, ['BA']);
  assert.deepStrictEqual(missed[0].typedAnswers, ['AB']);
  assert.deepStrictEqual(missed[1].remaining, ['DC']);
  assert.strictEqual(missed[0].health, 24);
  assert.strictEqual(missed[1].health, 0);
  assert.strictEqual(missed[0].healthDelta, -24);
  assert.strictEqual(missed[1].healthDelta, -24);
  assert.strictEqual(events[2].health, 0);
  assert.strictEqual(events[2].score, 20);

  const snapshot = engine.getSnapshot();
  assert.strictEqual(snapshot.status, 'game-over');
  assert.strictEqual(snapshot.health, 0);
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
  const engine = new AlphasharkEngine({ maxHealth: 24 });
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
  assert.strictEqual(engine.health, 0);

  engine.reset();
  assert.strictEqual(engine.status, 'ready');
  assert.strictEqual(engine.health, 24);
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
  assert.strictEqual(engine.health, 76);
  assert.strictEqual(engine.streak, 0);
  assert.strictEqual(engine.score, 53);
});

test('health defaults are 100 max, +1 answer, +2 solve, -2 wrong, -24 miss', function () {
  const engine = new AlphasharkEngine();
  assert.strictEqual(engine.config.maxHealth, 100);
  assert.strictEqual(engine.config.answerHeal, 1);
  assert.strictEqual(engine.config.solveHeal, 2);
  assert.strictEqual(engine.config.wrongAnswerDamage, 2);
  assert.strictEqual(engine.config.missDamage, 24);
  assert.strictEqual(engine.config.extraLifeScoreInterval, undefined,
                     'the score milestone extra-life feature is gone');
  assert.strictEqual(engine.health, 100);
  assert.strictEqual(engine.maxHealth, 100);
  assert.strictEqual(engine.getSnapshot().health, 100);
  assert.strictEqual(engine.getSnapshot().maxHealth, 100);
});

test('accepted answers and completed sharks heal up to max health', function () {
  const engine = new AlphasharkEngine({ maxHealth: 300 });
  engine.start();
  engine.spawnShark({
    questionId: 'q1', alpha: 'EOPRST', answers: ['POSTER', 'PRESTO'],
    lane: 0, travelMs: 10000
  });
  for (let i = 0; i < 5; i++) { engine.submitWord('STOPER'); }
  engine.drainEvents();
  assert.strictEqual(engine.health, 290);

  assert.strictEqual(engine.submitWord('POSTER').health, 291,
                     'a non-final answer heals +1');
  assert.strictEqual(engine.health, 291);
  let events = engine.drainEvents();
  assert.strictEqual(events[0].health, 291);
  assert.strictEqual(events[0].maxHealth, 300);
  assert.strictEqual(events[0].healthDelta, 1);

  assert.strictEqual(engine.submitWord('PRESTO').health, 294,
                     'the final answer heals +1 and completion heals +2');
  assert.strictEqual(engine.health, 294);
  events = engine.drainEvents();
  assert.strictEqual(events[0].type, 'word-accepted');
  assert.strictEqual(events[0].health, 292);
  assert.strictEqual(events[0].healthDelta, 1);
  assert.strictEqual(events[1].type, 'shark-solved');
  assert.strictEqual(events[1].health, 294);
  assert.strictEqual(events[1].healthDelta, 2);

  const capped = new AlphasharkEngine({ maxHealth: 100 });
  capped.start();
  capped.spawnShark({
    questionId: 'q2', alpha: 'AB', answers: ['AB'], lane: 0, travelMs: 1000
  });
  capped.submitWord('AB');
  assert.strictEqual(capped.health, 100, 'healing is capped at max health');
});

test('only true wrong answers damage health; typos and duplicates are exempt', function () {
  const engine = new AlphasharkEngine();
  engine.start();
  engine.spawnShark({
    questionId: 'q1', alpha: 'EOPRST', answers: ['POSTER', 'PRESTO'],
    lane: 0, travelMs: 10000
  });
  engine.drainEvents();

  engine.submitWord('ZZZZZZ'); // typo / invalid
  engine.submitWord('POSTER'); // accepted, full health stays capped
  engine.submitWord('POSTER'); // duplicate
  assert.strictEqual(engine.health, 100);
  engine.drainEvents();

  const wrong = engine.submitWord('STOPER');
  assert.strictEqual(wrong.health, 98);
  assert.strictEqual(engine.health, 98);
  const events = engine.drainEvents();
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].type, 'word-rejected');
  assert.strictEqual(events[0].reason, 'wrong-answer');
  assert.strictEqual(events[0].health, 98);
  assert.strictEqual(events[0].healthDelta, -2);
});

test('a wrong answer can end the game at zero health', function () {
  const engine = new AlphasharkEngine({ maxHealth: 4 });
  engine.start();
  engine.spawnShark({
    questionId: 'q1', alpha: 'EOPRST', answers: ['POSTER', 'PRESTO'],
    lane: 0, travelMs: 10000
  });
  engine.drainEvents();

  let result = engine.submitWord('STOPER');
  assert.strictEqual(result.accepted, false);
  assert.strictEqual(result.reason, 'wrong-answer');
  assert.strictEqual(result.health, 2);
  assert.strictEqual(engine.status, 'running');
  engine.drainEvents();

  result = engine.submitWord('STOPER');
  assert.strictEqual(result.health, 0);
  const events = engine.drainEvents();
  assert.deepStrictEqual(events.map(function (event) { return event.type; }),
                         ['word-rejected', 'game-over']);
  assert.strictEqual(events[1].health, 0);
  assert.strictEqual(engine.status, 'game-over');
  assert.strictEqual(engine.getSnapshot().status, 'game-over');
  assert.strictEqual(engine.getSnapshot().health, 0);
  assert.deepStrictEqual(engine.submitWord('POSTER'),
                         { accepted: false, reason: 'not-running', word: 'POSTER' });
});

test('miss damage is flat and clamps at zero', function () {
  const engine = new AlphasharkEngine({ maxHealth: 30 });
  engine.start();
  engine.spawnShark({
    questionId: 'a', alpha: 'AB', answers: ['AB'], lane: 0, travelMs: 1000
  });
  engine.spawnShark({
    questionId: 'b', alpha: 'CD', answers: ['CD'], lane: 1, travelMs: 1000
  });
  engine.drainEvents();
  engine.tick(1000);

  const events = engine.drainEvents();
  const missed = eventsOfType(events, 'shark-missed');
  assert.strictEqual(missed.length, 2);
  assert.strictEqual(missed[0].health, 6);
  assert.strictEqual(missed[0].healthDelta, -24);
  assert.strictEqual(missed[1].health, 0);
  assert.strictEqual(missed[1].healthDelta, -6);
  assert.strictEqual(events[2].type, 'game-over');
  assert.strictEqual(engine.health, 0);
});

test('eight solved single-anagram sharks offset one missed shark', function () {
  const engine = new AlphasharkEngine({ maxHealth: 1000 });
  engine.start();
  engine.spawnShark({
    questionId: 'miss', alpha: 'AB', answers: ['AB'], lane: 0, travelMs: 1000
  });
  engine.tick(1000);
  assert.strictEqual(engine.health, 976);
  engine.drainEvents();

  for (let i = 0; i < 8; i++) {
    engine.spawnShark({
      questionId: 'q' + i, alpha: 'CD', answers: ['CD'], lane: 0, travelMs: 1000
    });
    engine.submitWord('CD');
    engine.drainEvents();
  }
  assert.strictEqual(engine.health, 1000,
                     '8 * (+1 answer +2 solve) offsets a -24 miss');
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
