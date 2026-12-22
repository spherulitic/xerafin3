// Alphashark Canvas renderer core (#940).
const { test } = require('node:test');
const assert = require('node:assert');
const { AlphasharkRenderer } = require('../html/js/alphasharkRenderer.js');
const { makeCanvasContext } = require('./support');

function makeCanvas(ctx) {
  return {
    width: 0,
    height: 0,
    style: {},
    clientWidth: 0,
    clientHeight: 0,
    getContext: function (kind) { return kind === '2d' ? ctx : null; }
  };
}

function makeRenderer(overrides) {
  const ctx = makeCanvasContext();
  const canvas = makeCanvas(ctx);
  const container = { clientWidth: 800, clientHeight: 600 };
  const options = Object.assign({
    container: container,
    getSnapshot: function () {
      return { status: 'ready', lives: 3, score: 0, streak: 0, sharks: [], finished: [] };
    }
  }, overrides || {});
  const renderer = new AlphasharkRenderer(canvas, options);
  return { renderer, canvas, ctx, container };
}

function texts(ctx) {
  return ctx.ops.filter(function (op) { return op.op === 'text'; })
    .map(function (op) { return op.text; });
}

function fills(ctx) {
  return ctx.ops.filter(function (op) { return op.op === 'fill'; })
    .map(function (op) { return op.style; });
}

test('resize sizes the backing store, fits 16:9, and draws the arena', function () {
  const { renderer, canvas, ctx } = makeRenderer();
  const layout = renderer.resize(800, 600, 2);

  assert.strictEqual(canvas.width, 1600);
  assert.strictEqual(canvas.height, 1200);
  assert.strictEqual(layout.arenaCss.width, 800);
  assert.strictEqual(layout.arenaCss.height, 450);
  assert.strictEqual(layout.arenaCss.y, 75);
  assert.strictEqual(layout.tooSmall, false);

  renderer.render(1000);
  assert.ok(ctx.ops.some(function (op) { return op.op === 'fillRect'; }));
  assert.ok(texts(ctx).includes('LIVES 3'));
  assert.ok(texts(ctx).includes('SCORE 0'));
});

test('draws alphagram labels, exact counts, tier colors, and HUD from a snapshot', function () {
  const { renderer, ctx } = makeRenderer();
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running',
    lives: 2,
    score: 120,
    streak: 4,
    sharks: [
      {
        id: 1, alpha: 'EOPRST',
        answers: ['POSTER', 'PRESTO', 'REPOTS', 'STOPER', 'TOPERS'],
        remaining: ['REPOTS', 'STOPER', 'TOPERS'],
        typedAnswers: ['POSTER', 'PRESTO'],
        lane: 0, progress: 0.5
      },
      {
        id: 2, alpha: 'AB',
        answers: ['AB', 'BA'],
        remaining: ['BA'],
        typedAnswers: ['AB'],
        lane: 2, progress: 0.2
      }
    ],
    finished: []
  });

  renderer.render(1000);
  const drawn = texts(ctx);
  assert.ok(drawn.includes('EOPRST'));
  assert.ok(drawn.includes('3/5'));
  assert.ok(drawn.includes('AB'));
  assert.ok(drawn.includes('1/2'));
  assert.ok(drawn.includes('LIVES 2'));
  assert.ok(drawn.includes('SCORE 120'));
  assert.ok(drawn.includes('STREAK 4'));

  const painted = fills(ctx);
  assert.ok(painted.includes('#dc143c'), '5+ solution tier uses crimson');
  assert.ok(painted.includes('#f0e68c'), '2 solution tier uses khaki');
});

test('the count badge updates when remaining answers change', function () {
  const { renderer, ctx } = makeRenderer();
  renderer.resize(800, 600, 1);
  const shark = {
    id: 1, alpha: 'EOPRST',
    answers: ['POSTER', 'PRESTO', 'REPOTS'],
    remaining: ['PRESTO', 'REPOTS'],
    typedAnswers: ['POSTER'],
    lane: 1, progress: 0.4
  };
  renderer.setPreviewSnapshot({ status: 'running', lives: 3, score: 60, streak: 0,
                                sharks: [shark], finished: [] });
  renderer.render(100);
  assert.ok(texts(ctx).includes('2/3'));

  shark.remaining = ['REPOTS'];
  shark.typedAnswers = ['POSTER', 'PRESTO'];
  ctx.ops.length = 0;
  renderer.render(200);
  const drawn = texts(ctx);
  assert.ok(drawn.includes('1/3'));
  assert.strictEqual(drawn.includes('2/3'), false);
});

test('preview snapshot overrides and clears the live provider', function () {
  let live = { status: 'ready', lives: 3, score: 0, streak: 0, sharks: [], finished: [] };
  const { renderer, ctx } = makeRenderer({
    getSnapshot: function () { return live; }
  });
  renderer.resize(800, 600, 1);

  live = {
    status: 'running', lives: 3, score: 10, streak: 0,
    sharks: [{ id: 1, alpha: 'LIVE', answers: ['LIVE'], remaining: ['LIVE'],
               typedAnswers: [], lane: 0, progress: 0.3 }],
    finished: []
  };
  renderer.render(10);
  assert.ok(texts(ctx).includes('LIVE'));

  renderer.setPreviewSnapshot({
    status: 'running', lives: 3, score: 20, streak: 1,
    sharks: [{ id: 2, alpha: 'PREVIEW', answers: ['PREVIEW', 'PREVIEW'.split('').sort().join('')],
               remaining: ['PREVIEW'], typedAnswers: [], lane: 1, progress: 0.5 }],
    finished: []
  });
  ctx.ops.length = 0;
  renderer.render(20);
  assert.ok(texts(ctx).includes('PREVIEW'));

  renderer.clearPreviewSnapshot();
  ctx.ops.length = 0;
  renderer.render(30);
  const drawn = texts(ctx);
  assert.ok(drawn.includes('LIVE'));
  assert.strictEqual(drawn.includes('PREVIEW'), false);
});

test('resizing preserves the preview snapshot and redraws at the new scale', function () {
  const { renderer, canvas, ctx } = makeRenderer();
  renderer.setPreviewSnapshot({
    status: 'running', lives: 3, score: 0, streak: 0,
    sharks: [{ id: 1, alpha: 'EOPRST', answers: ['POSTER'],
               remaining: ['POSTER'], typedAnswers: [], lane: 0, progress: 0.5 }],
    finished: []
  });
  renderer.resize(800, 600, 1);
  renderer.render(1);

  const firstRight = ctx.ops.filter(function (op) { return op.op === 'text' && op.text === 'EOPRST'; })[0].x;
  renderer.resize(1200, 900, 2);
  assert.strictEqual(canvas.width, 2400);
  assert.strictEqual(canvas.height, 1800);
  ctx.ops.length = 0;
  renderer.render(2);

  const matches = ctx.ops.filter(function (op) { return op.op === 'text' && op.text === 'EOPRST'; });
  assert.strictEqual(matches.length, 1);
  assert.notStrictEqual(matches[0].x, firstRight);
  assert.ok(matches[0].x > firstRight);
});

test('reports tooSmall changes as the container shrinks and grows', function () {
  const changes = [];
  const { renderer } = makeRenderer({
    onTooSmallChange: function (tooSmall) { changes.push(tooSmall); }
  });
  assert.deepStrictEqual(changes, [false]);

  renderer.resize(360, 240, 1);
  assert.strictEqual(renderer.layout.tooSmall, true);
  assert.deepStrictEqual(changes, [false, true]);

  renderer.resize(800, 600, 1);
  assert.strictEqual(renderer.layout.tooSmall, false);
  assert.deepStrictEqual(changes, [false, true, false]);
});

test('the render loop runs the frame hook, redraws, and stops cleanly', function () {
  const callbacks = [];
  const cancelled = [];
  const frames = [];
  const { renderer, ctx } = makeRenderer({
    requestAnimationFrame: function (cb) { callbacks.push(cb); return callbacks.length; },
    cancelAnimationFrame: function (id) { cancelled.push(id); },
    onFrame: function (dt, now) { frames.push([dt, now]); }
  });

  assert.strictEqual(renderer.start(), true);
  assert.strictEqual(callbacks.length, 1);

  const first = callbacks.shift();
  first(1000);
  assert.deepStrictEqual(frames, [[0, 1000]]);
  assert.strictEqual(callbacks.length, 1);
  assert.ok(texts(ctx).includes('LIVES 3'));

  const second = callbacks.shift();
  second(1016);
  assert.deepStrictEqual(frames, [[0, 1000], [16, 1016]]);

  renderer.stop();
  assert.strictEqual(renderer.running, false);
  assert.ok(cancelled.length >= 1);
  assert.strictEqual(renderer.start(), true);
  renderer.stop();
});

test('destroy stops the loop and makes further start calls fail', function () {
  const callbacks = [];
  const { renderer } = makeRenderer({
    requestAnimationFrame: function (cb) { callbacks.push(cb); return 1; },
    cancelAnimationFrame: function () {}
  });
  renderer.start();
  renderer.destroy();
  assert.strictEqual(renderer.destroyed, true);
  assert.strictEqual(renderer.running, false);
  assert.strictEqual(renderer.start(), false);
});
