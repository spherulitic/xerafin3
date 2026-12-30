// Alphashark Canvas renderer core (#940).
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { test } = require('node:test');
const assert = require('node:assert');
const { AlphasharkRenderer } = require('../html/js/alphasharkRenderer.js');
const { AlphasharkLayout } = require('../html/js/alphasharkLayout.js');
const { ALPHASHARK_ASSET_MANIFEST } = require('../html/js/alphasharkAssets.js');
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
      return { status: 'ready', health: 100, maxHealth: 100, score: 0, streak: 0, sharks: [], finished: [] };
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

  renderer.render(1000);
  assert.ok(ctx.ops.some(function (op) { return op.op === 'fillRect'; }));
  assert.ok(texts(ctx).includes('HEALTH 100'));
  assert.ok(texts(ctx).includes('SCORE 0'));
});

test('draws alphagram labels, exact counts, tier colors, and HUD from a snapshot', function () {
  const { renderer, ctx } = makeRenderer();
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running',
    health: 50, maxHealth: 100,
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
  assert.ok(drawn.includes('HEALTH 50'));
  assert.ok(drawn.includes('SCORE 120'));
  assert.ok(drawn.includes('STREAK 4'));

  const painted = fills(ctx);
  assert.ok(painted.includes('#98fb98'), '3 remaining solutions use palegreen');
  assert.ok(painted.includes('#f0ffff'), '1 remaining solution uses azure');
});

test('draws displayAlpha while keeping canonical alpha for snapshots and logic', function () {
  const { renderer, ctx } = makeRenderer();
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running',
    health: 100, maxHealth: 100,
    score: 0,
    streak: 0,
    sharks: [{
      id: 1, alpha: 'ABCDEG', displayAlpha: 'AEBCDG',
      answers: ['ABCDEG'], remaining: ['ABCDEG'], typedAnswers: [],
      lane: 0, progress: 0.4
    }],
    finished: []
  });

  renderer.render(100);
  const drawn = texts(ctx);
  assert.ok(drawn.includes('AEBCDG'));
  assert.strictEqual(drawn.includes('ABCDEG'), false);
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
  renderer.setPreviewSnapshot({ status: 'running', health: 100, maxHealth: 100, score: 60, streak: 0,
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
  let live = { status: 'ready', health: 100, maxHealth: 100, score: 0, streak: 0, sharks: [], finished: [] };
  const { renderer, ctx } = makeRenderer({
    getSnapshot: function () { return live; }
  });
  renderer.resize(800, 600, 1);

  live = {
    status: 'running', health: 100, maxHealth: 100, score: 10, streak: 0,
    sharks: [{ id: 1, alpha: 'LIVE', answers: ['LIVE'], remaining: ['LIVE'],
               typedAnswers: [], lane: 0, progress: 0.3 }],
    finished: []
  };
  renderer.render(10);
  assert.ok(texts(ctx).includes('LIVE'));

  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 20, streak: 1,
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
    status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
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

test('renders at narrow laptop-sized stages without a size gate', function () {
  const { renderer, ctx, canvas } = makeRenderer();
  const layout = renderer.resize(360, 240, 1);
  assert.strictEqual(canvas.width, 360);
  assert.strictEqual(canvas.height, 240);
  assert.ok(layout.arenaCss.width > 0);
  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 10, streak: 1,
    sharks: [{ id: 1, alpha: 'AB', answers: ['AB'], remaining: ['AB'],
               typedAnswers: [], lane: 0, progress: 0.4 }],
    finished: []
  });
  renderer.render(100);
  assert.ok(texts(ctx).includes('AB'));
  assert.ok(texts(ctx).includes('SCORE 10'));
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
  assert.ok(texts(ctx).includes('HEALTH 100'));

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

function makeFakeImage(fail) {
  function FakeImage() {
    this.onload = null;
    this.onerror = null;
  }
  Object.defineProperty(FakeImage.prototype, 'src', {
    set: function (value) {
      this._src = value;
      if (fail) {
        if (this.onerror) { this.onerror(); }
      }
      else if (this.onload) {
        this.onload();
      }
    }
  });
  return FakeImage;
}

function makeSelectiveFakeImage(shouldFail) {
  function FakeImage() {
    this.onload = null;
    this.onerror = null;
  }
  Object.defineProperty(FakeImage.prototype, 'src', {
    set: function (value) {
      this._src = value;
      if (shouldFail && shouldFail(value)) {
        if (this.onerror) { this.onerror(); }
      }
      else if (this.onload) {
        this.onload();
      }
    }
  });
  return FakeImage;
}

const ENABLED_MANIFEST = {
  background: {
    src: 'bg.png', enabled: true, optional: true,
    frames: { cols: 1, rows: 1, width: 1200, height: 675 },
    pivot: { x: 0, y: 0 }, labelAnchor: null
  },
  vessel: {
    src: 'vessel.png', enabled: true, optional: true,
    frames: { cols: 1, rows: 1, width: 160, height: 120 },
    pivot: { x: 0.5, y: 0.5 }, anchor: { x: 1132, y: 337.5 },
    labelAnchor: null
  },
  shark: {
    src: 'shark.png', enabled: true, optional: true,
    frames: { cols: 4, rows: 2, width: 240, height: 120,
              swim: [0, 1], hit: [2], defeat: [3, 4, 5] },
    pivot: { x: 0.5, y: 0.5 }, labelAnchor: { x: 0, y: -76 }
  }
};

const SHARK_ONLY_MANIFEST = {
  background: ALPHASHARK_ASSET_MANIFEST.background,
  vessel: ALPHASHARK_ASSET_MANIFEST.vessel,
  life: ALPHASHARK_ASSET_MANIFEST.life,
  shark: ALPHASHARK_ASSET_MANIFEST.shark
};

const SPECIES_KEYS = [
  'shark', 'anglerfish', 'barracuda', 'garpike', 'jellyfish',
  'lionfish', 'octopus', 'pufferfish', 'stingray'
];

test('the default asset manifest carries paths and frame/pivot metadata with assets enabled', function () {
  assert.ok(ALPHASHARK_ASSET_MANIFEST.background.src);
  assert.ok(ALPHASHARK_ASSET_MANIFEST.vessel.src);
  assert.ok(ALPHASHARK_ASSET_MANIFEST.life.src);
  assert.strictEqual(ALPHASHARK_ASSET_MANIFEST.background.enabled, true);
  assert.strictEqual(ALPHASHARK_ASSET_MANIFEST.vessel.enabled, true);
  assert.strictEqual(ALPHASHARK_ASSET_MANIFEST.life.enabled, true);

  SPECIES_KEYS.forEach(function (key) {
    const entry = ALPHASHARK_ASSET_MANIFEST[key];
    assert.ok(entry, key + ' should be in the manifest');
    assert.ok(entry.src);
    assert.strictEqual(entry.enabled, true);
    assert.strictEqual(entry.species, true);
    assert.ok(entry.pivot);
    assert.ok(entry.labelAnchor);
    assert.strictEqual(entry.frames.cols, 2);
    assert.strictEqual(entry.frames.rows, 15);
    assert.strictEqual(entry.frames.width, 240);
    assert.strictEqual(entry.frames.height, 120);
    assert.deepStrictEqual(entry.frames.swim, [0, 1]);
    assert.deepStrictEqual(entry.frames.swallow, [2]);
    assert.deepStrictEqual(entry.frames.hit, [3]);
    assert.deepStrictEqual(entry.frames.defeat, [4, 5]);
    assert.strictEqual(entry.frames.tierRows, 3);
    assert.deepStrictEqual(entry.frames.tierOrder,
                           ['azure', 'plum', 'palegreen', 'yellowgreen', 'crimson']);
  });
});

test('the sprite sheet files exist and PNG dimensions match the manifest grids', function () {
  const html = path.join(__dirname, '..', 'html');
  Object.keys(ALPHASHARK_ASSET_MANIFEST).forEach(function (key) {
    const src = ALPHASHARK_ASSET_MANIFEST[key].src;
    assert.strictEqual(fs.existsSync(path.join(html, src)), true, src + ' should exist');
  });

  Object.keys(ALPHASHARK_ASSET_MANIFEST).forEach(function (key) {
    const entry = ALPHASHARK_ASSET_MANIFEST[key];
    if (!/\.png$/i.test(entry.src)) { return; }
    const frames = entry.frames;
    const png = fs.readFileSync(path.join(html, entry.src));
    assert.strictEqual(png.toString('ascii', 1, 4), 'PNG', entry.src);
    assert.strictEqual(png.readUInt32BE(16), frames.cols * frames.width, entry.src);
    assert.strictEqual(png.readUInt32BE(20), frames.rows * frames.height, entry.src);
  });

  const sharkFrames = ALPHASHARK_ASSET_MANIFEST.shark.frames;
  assert.deepStrictEqual(sharkFrames.swim, [0, 1]);
  assert.deepStrictEqual(sharkFrames.swallow, [2]);
  assert.deepStrictEqual(sharkFrames.hit, [3]);
  assert.deepStrictEqual(sharkFrames.defeat, [4, 5]);
  assert.strictEqual(sharkFrames.tierRows, 3);
  assert.deepStrictEqual(sharkFrames.tierOrder,
                         ['azure', 'plum', 'palegreen', 'yellowgreen', 'crimson']);
});

test('optional art loads through the manifest and is drawn when available', function () {
  const { renderer, ctx } = makeRenderer({
    assetManifest: ENABLED_MANIFEST,
    Image: makeFakeImage(false)
  });
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
    sharks: [{ id: 1, alpha: 'AB', answers: ['AB'], remaining: ['AB'],
               typedAnswers: [], lane: 0, progress: 0.4 }],
    finished: []
  });
  renderer.render(100);

  assert.strictEqual(renderer.assetState.background, 'loaded');
  assert.strictEqual(renderer.assetState.vessel, 'loaded');
  assert.strictEqual(renderer.assetState.shark, 'loaded');
  const drawImages = ctx.ops.filter(function (op) { return op.op === 'drawImage'; });
  assert.ok(drawImages.length >= 3, 'background, vessel and shark use loaded images');
});

test('missing optional art falls back to procedural drawing without breaking the game', function () {
  const { renderer, ctx } = makeRenderer({
    assetManifest: ENABLED_MANIFEST,
    Image: makeFakeImage(true)
  });
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
    sharks: [{ id: 1, alpha: 'AB', answers: ['AB'], remaining: ['AB'],
               typedAnswers: [], lane: 0, progress: 0.4 }],
    finished: []
  });
  renderer.render(100);

  assert.strictEqual(renderer.assetState.background, 'fallback');
  assert.strictEqual(renderer.assetState.vessel, 'fallback');
  assert.strictEqual(renderer.assetState.shark, 'fallback');
  assert.strictEqual(ctx.ops.filter(function (op) { return op.op === 'drawImage'; }).length, 0);
  assert.ok(texts(ctx).includes('AB'));
  assert.ok(texts(ctx).includes('SCORE 0'));
});

test('shark sprites use the tier rows from the combined sheet', function () {
  const { renderer, ctx } = makeRenderer({
    assetManifest: SHARK_ONLY_MANIFEST,
    Image: makeFakeImage(false)
  });
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
    sharks: [
      { id: 1, alpha: 'AB', answers: ['AB'], remaining: ['AB'],
        typedAnswers: [], lane: 0, progress: 0.2 },
      { id: 2, alpha: 'EOPRST', answers: ['A', 'B', 'C', 'D', 'E'],
        remaining: ['A', 'B', 'C', 'D', 'E'], typedAnswers: [], lane: 2, progress: 0.5 }
    ],
    finished: []
  });
  renderer.render(0);
  const draws = ctx.ops.filter(function (op) {
    return op.op === 'drawImage' && op.args[3] === 240 && op.args[4] === 120;
  }).map(function (op) { return op.args[2]; }).sort(function (a, b) { return a - b; });
  assert.deepStrictEqual(draws, [0, 1440],
                         'azure uses row 0 and crimson uses row 12');
});

test('word acceptance shows the hit frame briefly, then returns to swimming', function () {
  const { renderer, ctx } = makeRenderer({
    assetManifest: SHARK_ONLY_MANIFEST,
    Image: makeFakeImage(false)
  });
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
    sharks: [{ id: 1, alpha: 'AB', answers: ['AB'], remaining: ['AB'],
               typedAnswers: [], lane: 0, progress: 0.3 }],
    finished: []
  });
  renderer.render(1000);
  renderer.handleEvent({ type: 'word-accepted', sharkId: 1, alpha: 'AB',
                         totalSolutions: 1 }, 1000);
  ctx.ops.length = 0;
  renderer.render(1000);
  let draws = ctx.ops.filter(function (op) {
    return op.op === 'drawImage' && op.args[3] === 240 && op.args[4] === 120;
  });
  assert.strictEqual(draws.length, 1);
  assert.strictEqual(draws[0].args[2], 120, 'hit is frame 3 in the azure tier');

  ctx.ops.length = 0;
  renderer.render(1300);
  draws = ctx.ops.filter(function (op) {
    return op.op === 'drawImage' && op.args[3] === 240 && op.args[4] === 120;
  });
  assert.strictEqual(draws.length, 1);
  assert.notStrictEqual(draws[0].args[2], 120, 'hit frame expires back to swim');
});

test('solved sharks play hit then defeat sprite frames', function () {
  const { renderer, ctx } = makeRenderer({
    assetManifest: SHARK_ONLY_MANIFEST,
    Image: makeFakeImage(false)
  });
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
    sharks: [{ id: 1, alpha: 'AB', answers: ['AB'], remaining: ['AB'],
               typedAnswers: [], lane: 0, progress: 0.3 }],
    finished: []
  });
  renderer.render(0);
  renderer.handleEvent({ type: 'shark-solved', sharkId: 1, alpha: 'AB',
                         totalSolutions: 1, answers: ['AB'] }, 1000);
  renderer.setPreviewSnapshot({ status: 'running', health: 100, maxHealth: 100, score: 10, streak: 1,
                                sharks: [], finished: [] });

  ctx.ops.length = 0;
  renderer.render(1000);
  let draws = ctx.ops.filter(function (op) {
    return op.op === 'drawImage' && op.args[3] === 240 && op.args[4] === 120;
  });
  assert.strictEqual(draws.length, 1);
  assert.strictEqual(draws[0].args[2], 120, 'starts with the hit frame');

  ctx.ops.length = 0;
  renderer.render(1300);
  draws = ctx.ops.filter(function (op) {
    return op.op === 'drawImage' && op.args[3] === 240 && op.args[4] === 120;
  });
  assert.strictEqual(draws.length, 1);
  assert.strictEqual(draws[0].args[2], 240, 'finishes with the last defeat frame');
});

test('missed sharks use the open-jaw sprite frame for the swallow', function () {
  const { renderer, ctx } = makeRenderer({
    assetManifest: SHARK_ONLY_MANIFEST,
    Image: makeFakeImage(false)
  });
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
    sharks: [{ id: 1, alpha: 'EOPRST', answers: ['A', 'B', 'C', 'D', 'E'],
               remaining: ['A', 'B', 'C', 'D', 'E'], typedAnswers: [],
               lane: 1, progress: 0.4 }],
    finished: []
  });
  renderer.render(0);
  renderer.handleEvent({ type: 'shark-missed', sharkId: 1, alpha: 'EOPRST',
                         totalSolutions: 5, answers: ['A', 'B', 'C', 'D', 'E'] }, 1000);
  renderer.setPreviewSnapshot({ status: 'running', health: 50, maxHealth: 100, score: 0, streak: 0,
                                sharks: [], finished: [] });

  ctx.ops.length = 0;
  renderer.render(1100);
  const draws = ctx.ops.filter(function (op) {
    return op.op === 'drawImage' && op.args[3] === 240 && op.args[4] === 120;
  });
  assert.strictEqual(draws.length, 1);
  assert.strictEqual(draws[0].args[2], 1560,
                     'crimson swallow frame uses row 13 of the tier sheet');
});

test('HUD draws a smooth health bar with severity colors and a text fallback', function () {
  const { renderer, ctx } = makeRenderer();
  renderer.resize(800, 600, 1);
  const colors = ['#7ee787', '#ffd166', '#ff7b72'];
  function barBackground() {
    return ctx.ops.find(function (op) {
      return op.op === 'fillRect' && op.height === 22 &&
        op.style === 'rgba(190, 244, 255, 0.18)';
    });
  }
  function barFill() {
    return ctx.ops.find(function (op) {
      return op.op === 'fillRect' && op.height === 22 &&
        colors.indexOf(op.style) !== -1;
    });
  }

  renderer.setPreviewSnapshot({ status: 'running', health: 75, maxHealth: 100,
                                score: 10, streak: 1, sharks: [], finished: [] });
  renderer.render(100);
  assert.ok(texts(ctx).includes('HEALTH 75'));
  assert.ok(texts(ctx).includes('SCORE 10'));
  assert.ok(texts(ctx).includes('STREAK 1'));
  assert.strictEqual(barBackground().width, 280);
  assert.strictEqual(barFill().width, 210, 'fill width is proportional to health');
  assert.strictEqual(barFill().style, '#7ee787', 'high health is green');
  assert.strictEqual(ctx.ops.some(function (op) {
    return op.op === 'drawImage' && op.args[3] === 48 && op.args[4] === 36;
  }), false, 'life icons are replaced by the health bar');
  const scoreText = ctx.ops.find(function (op) {
    return op.op === 'text' && op.text === 'SCORE 10';
  });
  const streakText = ctx.ops.find(function (op) {
    return op.op === 'text' && op.text === 'STREAK 1';
  });
  assert.strictEqual(scoreText.x, 580);
  assert.strictEqual(streakText.x, 860);

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'running', health: 50, maxHealth: 100,
                                score: 10, streak: 1, sharks: [], finished: [] });
  renderer.render(150);
  assert.ok(texts(ctx).includes('HEALTH 50'));
  assert.strictEqual(barFill().width, 140);
  assert.strictEqual(barFill().style, '#ffd166', 'mid health is amber');

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'running', health: 25, maxHealth: 100,
                                score: 10, streak: 1, sharks: [], finished: [] });
  renderer.render(175);
  assert.ok(texts(ctx).includes('HEALTH 25'));
  assert.strictEqual(barFill().width, 70);
  assert.strictEqual(barFill().style, '#ff7b72', 'low health is red');

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'running', health: 0, maxHealth: 100,
                                score: 10, streak: 1, sharks: [], finished: [] });
  renderer.render(200);
  assert.ok(texts(ctx).includes('HEALTH 0'));
  assert.strictEqual(barFill(), undefined, 'empty health draws no fill');
  assert.ok(texts(ctx).includes('SCORE 10'));

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'running', health: 120, maxHealth: 100,
                                score: 10, streak: 1, sharks: [], finished: [] });
  renderer.render(225);
  assert.ok(texts(ctx).includes('HEALTH 100'), 'displayed health is clamped to max');
  assert.strictEqual(barFill().width, 280);

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'running', health: 100, maxHealth: 200,
                                score: 10, streak: 1, sharks: [], finished: [] });
  renderer.render(250);
  assert.ok(texts(ctx).includes('HEALTH 100'));
  assert.strictEqual(barFill().width, 140, 'bar uses health / maxHealth');
  assert.strictEqual(barFill().style, '#ffd166');

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'running', score: 10, streak: 1,
                                sharks: [], finished: [] });
  renderer.render(300);
  assert.ok(texts(ctx).includes('HEALTH --'));
  assert.strictEqual(barFill(), undefined);
  assert.strictEqual(barBackground().width, 280);
});

test('shark tier color follows remaining solutions, not total solutions', function () {
  const { renderer, ctx } = makeRenderer();
  renderer.resize(800, 600, 1);
  const answers = ['A', 'B', 'C', 'D', 'E'];
  const cases = [
    { remaining: answers.slice(0, 5), typed: [], color: '#dc143c', count: '5/5' },
    { remaining: answers.slice(0, 4), typed: answers.slice(4), color: '#9acd32', count: '4/5' },
    { remaining: answers.slice(0, 3), typed: answers.slice(3), color: '#98fb98', count: '3/5' },
    { remaining: answers.slice(0, 2), typed: answers.slice(2), color: '#dda0dd', count: '2/5' },
    { remaining: answers.slice(0, 1), typed: answers.slice(1), color: '#f0ffff', count: '1/5' }
  ];

  cases.forEach(function (item) {
    ctx.ops.length = 0;
    renderer.setPreviewSnapshot({
      status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
      sharks: [{
        id: 1, alpha: 'EOPRST', answers: answers,
        remaining: item.remaining, typedAnswers: item.typed,
        lane: 0, progress: 0.4
      }],
      finished: []
    });
    renderer.render(100);
    assert.ok(texts(ctx).includes(item.count), item.count + ' count stays visible');
    assert.ok(fills(ctx).includes(item.color),
              item.count + ' uses tier color ' + item.color);
  });
});

test('shark sprite row follows remaining solutions as answers are found', function () {
  const { renderer, ctx } = makeRenderer({
    assetManifest: SHARK_ONLY_MANIFEST,
    Image: makeFakeImage(false)
  });
  renderer.resize(800, 600, 1);
  const answers = ['A', 'B', 'C', 'D', 'E'];
  function rowYFor(remaining) {
    ctx.ops.length = 0;
    renderer.setPreviewSnapshot({
      status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
      sharks: [{
        id: 1, alpha: 'EOPRST', answers: answers,
        remaining: remaining,
        typedAnswers: answers.filter(function (a) { return remaining.indexOf(a) === -1; }),
        lane: 0, progress: 0.4
      }],
      finished: []
    });
    renderer.render(100);
    const draw = ctx.ops.find(function (op) {
      return op.op === 'drawImage' && op.args[3] === 240 && op.args[4] === 120;
    });
    assert.ok(draw);
    return draw.args[2];
  }

  assert.strictEqual(rowYFor(answers.slice(0, 5)), 1440, '5+ remaining: crimson row');
  assert.strictEqual(rowYFor(answers.slice(0, 4)), 1080, '4 remaining: yellowgreen row');
  assert.strictEqual(rowYFor(answers.slice(0, 3)), 720, '3 remaining: palegreen row');
  assert.strictEqual(rowYFor(answers.slice(0, 2)), 360, '2 remaining: plum row');
  assert.strictEqual(rowYFor(answers.slice(0, 1)), 0, '1 remaining: azure row');
});

test('event tiers use remaining counts for effects', function () {
  const { renderer } = makeRenderer();
  renderer.resize(800, 600, 1);
  assert.strictEqual(renderer._tierForEvent({ remaining: 2, totalSolutions: 5 }).color,
                     'plum');
  assert.strictEqual(renderer._tierForEvent({ remaining: 0, totalSolutions: 5 }).color,
                     'azure');
  assert.strictEqual(renderer._tierForEvent({ remaining: ['A', 'B'] }).color,
                     'plum');
  assert.strictEqual(renderer._tierForEvent({ totalSolutions: 5 }).color,
                     'crimson', 'events without remaining fall back to total solutions');
});

test('sprite drawing respects the manifest pivot', function () {
  const { renderer, ctx } = makeRenderer({
    assetManifest: ENABLED_MANIFEST,
    Image: makeFakeImage(false)
  });
  const entry = {
    frames: { cols: 1, rows: 1, width: 100, height: 50 },
    pivot: { x: 0.25, y: 0.5 }
  };
  renderer._drawSpriteFrame(ctx, {}, entry, 0, 10, 20);
  const draw = ctx.ops.find(function (op) { return op.op === 'drawImage'; });
  assert.strictEqual(draw.args[5], -25);
  assert.strictEqual(draw.args[6], -25);
});

test('pause, game-over, and ended states draw their overlays', function () {
  const { renderer, ctx } = makeRenderer();
  renderer.resize(800, 600, 1);

  renderer.setPreviewSnapshot({ status: 'paused', health: 100, maxHealth: 100, score: 50, streak: 1,
                                sharks: [], finished: [] });
  renderer.render(10);
  assert.ok(texts(ctx).includes('PAUSED'));
  assert.ok(texts(ctx).includes('Click Resume to continue.'));

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'game-over', health: 0, maxHealth: 100, score: 120, streak: 0,
                                sharks: [], finished: [] });
  renderer.render(20);
  assert.ok(texts(ctx).includes('GAME OVER'));
  assert.ok(texts(ctx).includes('Score: 120'));
  assert.ok(texts(ctx).includes('Press Enter to play again'));

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'ended', health: 50, maxHealth: 100, score: 40, streak: 0,
                                sharks: [], finished: [] });
  renderer.render(30);
  assert.ok(texts(ctx).includes('GAME ENDED'));

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'quiz-complete', health: 50, maxHealth: 100, score: 80, streak: 1,
                                sharks: [], finished: [] });
  renderer.render(40);
  assert.ok(texts(ctx).includes('QUIZ COMPLETE'));

  ctx.ops.length = 0;
  renderer.setPreviewSnapshot({ status: 'victory', health: 50, maxHealth: 100, score: 900, streak: 4,
                                maxWaves: 25, sharks: [], finished: [] });
  renderer.render(50);
  assert.ok(texts(ctx).includes('VICTORY!'));
  assert.ok(texts(ctx).includes('25 waves cleared!'));
});

test('resize invokes the optional onResize callback', function () {
  const calls = [];
  const { renderer } = makeRenderer({
    onResize: function (layout) { calls.push(layout.arenaCss.width); }
  });
  const initial = calls.length;
  renderer.resize(800, 600, 1);
  renderer.resize(900, 600, 1);
  assert.ok(calls.length >= initial + 2);
  assert.strictEqual(calls[calls.length - 1], 900);
});

test('the renderer script loads before its sibling layout/assets scripts without require', function () {
  const js = path.join(__dirname, '..', 'html', 'js');
  const dom = new JSDOM('<!doctype html><html><body></body></html>',
    { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom.window;
  try {
    // This is the browser order that broke when Apps scripts load in parallel:
    // the renderer evaluates first, with no Node require().
    assert.doesNotThrow(function () {
      w.eval(fs.readFileSync(path.join(js, 'alphasharkRenderer.js'), 'utf8'));
    });

    // The sibling scripts finish loading after the renderer.
    w.eval(fs.readFileSync(path.join(js, 'alphasharkLayout.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(js, 'alphasharkAssets.js'), 'utf8'));

    const ctx = makeCanvasContext();
    const canvas = makeCanvas(ctx);
    const renderer = new w.AlphasharkRenderer(canvas, {
      container: { clientWidth: 800, clientHeight: 600 }
    });
    renderer.resize(800, 600, 1);
    renderer.render(1);
    assert.ok(texts(ctx).includes('HEALTH 100'));
  } finally {
    dom.window.close();
  }
});

test('accepted, solved, and missed events create effects that expire', function () {
  const { renderer, ctx } = makeRenderer();
  renderer.resize(800, 600, 1);
  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 0, streak: 0,
    sharks: [{ id: 1, alpha: 'AB', answers: ['AB', 'BA'],
               remaining: ['AB', 'BA'], typedAnswers: [], lane: 0, progress: 0.4 }],
    finished: []
  });
  renderer.render(1000);
  ctx.ops.length = 0;

  renderer.handleEvents([
    { type: 'word-accepted', sharkId: 1, alpha: 'AB', totalSolutions: 2 },
    { type: 'shark-solved', sharkId: 1, alpha: 'AB', totalSolutions: 2,
      answers: ['AB', 'BA'] },
    { type: 'shark-missed', sharkId: 1, alpha: 'AB', totalSolutions: 2,
      answers: ['AB', 'BA'] }
  ], 1000);

  const types = renderer.effects.map(function (effect) { return effect.type; });
  assert.ok(types.includes('projectile'));
  assert.ok(types.includes('burst'));
  assert.ok(types.includes('miss'));
  assert.ok(types.includes('swallow'));
  const swallow = renderer.effects.find(function (effect) { return effect.type === 'swallow'; });
  assert.ok(swallow.toX + 105 * 1.67 <= AlphasharkLayout.LOGICAL_WIDTH,
            'scaled shark snout stays inside the arena');

  renderer.render(1100);
  assert.ok(ctx.ops.some(function (op) { return op.op === 'stroke'; }));
  assert.ok(ctx.ops.some(function (op) { return op.op === 'fill'; }));
  assert.ok(ctx.ops.some(function (op) {
    return op.op === 'fillRect' && typeof op.style === 'string' &&
           op.style.indexOf('rgba(220, 20, 60') === 0;
  }));
  ctx.ops.length = 0;
  renderer.render(1400);
  assert.ok(fills(ctx).includes('#1a0a10'), 'open mouth interior is drawn');
  assert.ok(fills(ctx).includes('#f4fbff'), 'teeth are drawn');
  renderer.render(1800);

  renderer.render(2000);
  assert.deepStrictEqual(renderer.effects, []);
});

function makeSpeciesRenderer(options) {
  return makeRenderer(Object.assign({
    assetManifest: ALPHASHARK_ASSET_MANIFEST,
    Image: makeFakeImage(false)
  }, options || {}));
}

function previewShark(id, alpha, lane) {
  return {
    id: id,
    alpha: alpha,
    answers: [alpha],
    remaining: [alpha],
    typedAnswers: [],
    lane: lane || 0,
    progress: 0.3
  };
}

function speciesDrawn(ctx) {
  return ctx.ops.filter(function (op) {
    return op.op === 'drawImage' && op.args.length >= 5 &&
      op.args[3] === 240 && op.args[4] === 120;
  }).map(function (op) {
    return path.basename(op.args[0]._src);
  });
}

function renderSpecies(renderer, ctx, sharks, now) {
  renderer.setPreviewSnapshot({
    status: 'running', health: 100, maxHealth: 100, score: 0, streak: 1,
    sharks: sharks, finished: []
  });
  ctx.ops.length = 0;
  renderer.render(now || 0);
  return speciesDrawn(ctx);
}

test('species selection is deterministic and rotated by alphagram length', function () {
  const { renderer, ctx } = makeSpeciesRenderer();
  renderer.resize(800, 600, 1);

  assert.deepStrictEqual(
    renderSpecies(renderer, ctx, [
      previewShark(1, 'AB', 0),
      previewShark(2, 'CAT', 1),
      previewShark(3, 'LOVE', 2),
      previewShark(4, 'WORD', 0)
    ]),
    ['jellyfish.png', 'pufferfish.png', 'stingray.png', 'jellyfish.png'],
    '2-4 letter words rotate jellyfish, pufferfish, stingray');

  assert.deepStrictEqual(
    renderSpecies(renderer, ctx, [
      previewShark(1, 'ABCDE', 0),
      previewShark(2, 'ABCDEF', 1),
      previewShark(3, 'ABCDEFG', 2),
      previewShark(4, 'ABCDEFGH', 0),
      previewShark(5, 'ABCDEFGHI', 1),
      previewShark(6, 'ABCDEFGHIJ', 2),
      previewShark(7, 'ABCDEFGHIJK', 0),
      previewShark(8, 'ABCDEFGHIJKL', 1),
      previewShark(9, 'ABCDEFGHIJKLM', 2)
    ]),
    ['shark.png', 'anglerfish.png', 'barracuda.png', 'garpike.png',
     'lionfish.png', 'pufferfish.png', 'stingray.png', 'shark.png',
     'anglerfish.png'],
    '5-7 and 9+ letter words rotate every species except jellyfish and octopus');
});

test('eight-letter words include octopus and other lengths never do', function () {
  const { renderer, ctx } = makeSpeciesRenderer();
  renderer.resize(800, 600, 1);

  assert.deepStrictEqual(
    renderSpecies(renderer, ctx, [
      previewShark(1, 'ABCDEFGH', 0),
      previewShark(2, 'EOPRSTUV', 1),
      previewShark(3, 'LMNOPQRS', 2),
      previewShark(4, 'ABCDEFGH', 0),
      previewShark(5, 'EOPRSTUV', 1),
      previewShark(6, 'LMNOPQRS', 2),
      previewShark(7, 'ABCDEFGH', 0),
      previewShark(8, 'EOPRSTUV', 1),
      previewShark(9, 'LMNOPQRS', 2)
    ]),
    ['shark.png', 'anglerfish.png', 'barracuda.png', 'garpike.png',
     'lionfish.png', 'octopus.png', 'pufferfish.png', 'stingray.png',
     'shark.png'],
    '8-letter words rotate every species except jellyfish, including octopus');

  const otherLengths = [
    previewShark(1, 'ABCDE', 0),
    previewShark(2, 'ABCDEF', 1),
    previewShark(3, 'ABCDEFG', 2),
    previewShark(4, 'ABCDEFGHI', 0),
    previewShark(5, 'ABCDEFGHIJ', 1),
    previewShark(6, 'ABCDEFGHIJK', 2),
    previewShark(7, 'ABCDEFGHIJKL', 0),
    previewShark(8, 'ABCDEFGHIJKLM', 1)
  ];
  const rendered = renderSpecies(renderer, ctx, otherLengths);
  assert.strictEqual(rendered.indexOf('octopus.png'), -1,
                     'octopus is never selected for lengths other than 8');
});

test('a shark keeps the same species across swim frames and animation time', function () {
  const { renderer, ctx } = makeSpeciesRenderer();
  renderer.resize(800, 600, 1);
  const shark = previewShark(2, 'ABCDEFG', 0);

  assert.deepStrictEqual(renderSpecies(renderer, ctx, [shark], 0),
                         ['anglerfish.png']);
  assert.deepStrictEqual(renderSpecies(renderer, ctx, [shark], 440),
                         ['anglerfish.png']);
  assert.deepStrictEqual(renderSpecies(renderer, ctx, [shark], 10000),
                         ['anglerfish.png']);
});

test('every species sheet provides all six poses across all five tiers', function () {
  const { renderer, ctx } = makeSpeciesRenderer();
  renderer.resize(800, 600, 1);
  const tiers = ['azure', 'plum', 'palegreen', 'yellowgreen', 'crimson'];

  SPECIES_KEYS.forEach(function (key) {
    const entry = ALPHASHARK_ASSET_MANIFEST[key];
    tiers.forEach(function (tier, tierIndex) {
      for (let frameInTier = 0; frameInTier < 6; frameInTier += 1) {
        ctx.ops.length = 0;
        const drew = renderer._drawSharkPose(ctx, 120, 60, frameInTier, tier,
                                             1, 1, key);
        assert.strictEqual(drew, true, key + ' should draw');
        const draw = ctx.ops.find(function (op) { return op.op === 'drawImage'; });
        assert.ok(draw);
        assert.strictEqual(draw.args[0]._src, entry.src, key + ' uses its own sheet');
        assert.strictEqual(draw.args[1], (frameInTier % 2) * 240);
        assert.strictEqual(draw.args[2],
                           (tierIndex * 3 + Math.floor(frameInTier / 2)) * 120);
        assert.strictEqual(draw.args[3], 240);
        assert.strictEqual(draw.args[4], 120);
      }
    });
  });
});

test('species bite wording matches each fish and falls back to shark', function () {
  const { renderer } = makeSpeciesRenderer();
  const expected = {
    shark: 'Shark Bite!',
    anglerfish: 'Anglerfish Bite!',
    barracuda: 'Barracuda Bite!',
    garpike: 'Garpike Bite!',
    jellyfish: 'Jellyfish Sting!',
    lionfish: 'Lionfish Bite!',
    octopus: 'Octopus Bite!',
    pufferfish: 'Pufferfish Bite!',
    stingray: 'Stingray Sting!'
  };
  Object.keys(expected).forEach(function (key) {
    assert.strictEqual(renderer.speciesBiteLabel(key), expected[key]);
  });
  assert.strictEqual(renderer.speciesBiteLabel('unknown'), 'Shark Bite!');
  assert.strictEqual(renderer.speciesName('lionfish'), 'Lionfish');
});

test('missed events carry the resolved fish species for bite wording', function () {
  const { renderer } = makeSpeciesRenderer();
  renderer.resize(800, 600, 1);
  const event = {
    type: 'shark-missed', sharkId: 1, alpha: 'ABCD',
    answers: ['ABCD'], typedAnswers: []
  };
  renderer.handleEvent(event, 1000);
  assert.strictEqual(event.species, 'jellyfish');
  assert.strictEqual(renderer.effects.find(function (effect) {
    return effect.type === 'swallow';
  }).species, event.species);
});

test('defeat and swallow effects keep the shark species, including stored fallback', function () {
  const { renderer, ctx } = makeSpeciesRenderer();
  renderer.resize(800, 600, 1);

  renderSpecies(renderer, ctx, [previewShark(2, 'ABCDEFG', 0)], 0);
  renderer.handleEvent({
    type: 'shark-solved', sharkId: 2, alpha: 'ABCDEFG',
    totalSolutions: 2, answers: ['ABCDEFG', 'GFEDCBA']
  }, 1000);
  renderer.setPreviewSnapshot({ status: 'running', health: 100, maxHealth: 100, score: 10,
                                streak: 1, sharks: [], finished: [] });
  ctx.ops.length = 0;
  renderer.render(1100);
  assert.ok(speciesDrawn(ctx).includes('anglerfish.png'),
            'defeat effect uses the solved shark species');

  renderer.effects = [];
  ctx.ops.length = 0;
  renderer.handleEvent({
    type: 'shark-missed', sharkId: 7, alpha: 'ABCDEF',
    totalSolutions: 5, answers: ['ABCDEF', 'FEDCBA', 'ABCDEF']
  }, 2000);
  assert.strictEqual(renderer.effects.find(function (effect) {
    return effect.type === 'swallow';
  }).species, 'stingray', 'missed event resolves the species from its alpha');

  renderer.effects = [];
  renderSpecies(renderer, ctx, [previewShark(2, 'ABCDEFG', 0)], 3000);
  renderer.handleEvent({ type: 'shark-solved', sharkId: 2 }, 4000);
  assert.strictEqual(renderer.effects.find(function (effect) {
    return effect.type === 'shark-defeat';
  }).species, 'anglerfish', 'missing event alpha reuses the stored species');

  renderer.effects = [];
  renderer.handleEvent({ type: 'shark-solved', sharkId: 99 }, 5000);
  assert.strictEqual(renderer.effects.find(function (effect) {
    return effect.type === 'shark-defeat';
  }).species, 'shark', 'unknown event falls back to the legacy shark sheet');
});

test('missing species assets fall back within the bucket and then to shark', function () {
  const failAnglerfishBarracuda = makeSelectiveFakeImage(function (src) {
    return src.indexOf('anglerfish.png') !== -1 || src.indexOf('barracuda.png') !== -1;
  });
  const { renderer, ctx } = makeSpeciesRenderer({
    Image: failAnglerfishBarracuda
  });
  renderer.resize(800, 600, 1);

  assert.strictEqual(renderer.assetState.anglerfish, 'fallback');
  assert.strictEqual(renderer.assetState.barracuda, 'fallback');
  assert.strictEqual(renderer.assetState.garpike, 'loaded');
  assert.deepStrictEqual(
    renderSpecies(renderer, ctx, [
      previewShark(2, 'ABCDEF', 0),
      previewShark(3, 'ABCDE', 1)
    ]),
    ['garpike.png', 'garpike.png'],
    'failed long-bucket species fall back to another loaded species in the bucket');

  const failJellyfish = makeSelectiveFakeImage(function (src) {
    return src.indexOf('jellyfish.png') !== -1;
  });
  const second = makeSpeciesRenderer({ Image: failJellyfish });
  second.renderer.resize(800, 600, 1);
  assert.deepStrictEqual(
    renderSpecies(second.renderer, second.ctx, [previewShark(1, 'AB', 0)]),
    ['pufferfish.png'],
    'failed short-bucket species fall back to the next loaded species in the bucket');

  const failShortBucket = makeSelectiveFakeImage(function (src) {
    return src.indexOf('jellyfish.png') !== -1 ||
      src.indexOf('pufferfish.png') !== -1 ||
      src.indexOf('stingray.png') !== -1;
  });
  const third = makeSpeciesRenderer({ Image: failShortBucket });
  third.renderer.resize(800, 600, 1);
  assert.deepStrictEqual(
    renderSpecies(third.renderer, third.ctx, [previewShark(1, 'AB', 0)]),
    ['shark.png'],
    'an empty short bucket falls back to the legacy shark sheet');
});

test('all failed species use procedural drawing and still render effects', function () {
  const failSpecies = makeSelectiveFakeImage(function (src) {
    return src.indexOf('images/alphashark/') !== -1 &&
      src.indexOf('background.jpg') === -1 &&
      src.indexOf('vessel.png') === -1 &&
      src.indexOf('life.png') === -1;
  });
  const { renderer, ctx } = makeSpeciesRenderer({ Image: failSpecies });
  renderer.resize(800, 600, 1);
  const shark = previewShark(1, 'AB', 0);

  const drawn = renderSpecies(renderer, ctx, [shark], 0);
  assert.deepStrictEqual(drawn, [], 'no species sheet is drawn when all fail');
  assert.ok(texts(ctx).includes('AB'), 'alphagram label still renders');
  assert.ok(fills(ctx).includes('#f0ffff'), 'procedural body uses the tier color');

  renderer.handleEvent({
    type: 'shark-solved', sharkId: 1, alpha: 'AB',
    totalSolutions: 1, answers: ['AB']
  }, 1000);
  renderer.setPreviewSnapshot({ status: 'running', health: 100, maxHealth: 100, score: 10,
                                streak: 1, sharks: [], finished: [] });
  ctx.ops.length = 0;
  renderer.render(1100);
  assert.deepStrictEqual(speciesDrawn(ctx), []);
  assert.ok(fills(ctx).includes('#1a0a10'),
            'procedural defeat fallback still draws an enemy body');
});
