// Alphashark layout/scale helpers (#940).
const { test } = require('node:test');
const assert = require('node:assert');
const { AlphasharkLayout } = require('../html/js/alphasharkLayout.js');

function close(actual, expected, epsilon) {
  assert.ok(Math.abs(actual - expected) <= (epsilon || 1e-6),
            'expected ' + actual + ' to be within ' + (epsilon || 1e-6) + ' of ' + expected);
}

test('fits a 16:9 arena into the stage and computes HiDPI backing dimensions', function () {
  const layout = AlphasharkLayout.computeLayout({ width: 800, height: 600, dpr: 2 });

  assert.strictEqual(layout.logicalWidth, 1200);
  assert.strictEqual(layout.logicalHeight, 675);
  close(layout.arenaCss.width, 800);
  close(layout.arenaCss.height, 450);
  close(layout.arenaCss.x, 0);
  close(layout.arenaCss.y, 75);
  assert.strictEqual(layout.backingWidth, 1600);
  assert.strictEqual(layout.backingHeight, 1200);
  assert.strictEqual(layout.dpr, 2);
  assert.strictEqual(layout.tooSmall, false);
  close(layout.labelFontCss, 32 * (800 / 1200));
  assert.ok(layout.labelFontCss >= AlphasharkLayout.LABEL_FONT_MIN_CSS);
  assert.ok(layout.labelFontCss <= AlphasharkLayout.LABEL_FONT_MAX_CSS);
});

test('letterboxes a wide stage and clamps the label font at large sizes', function () {
  const layout = AlphasharkLayout.computeLayout({ width: 2400, height: 700, dpr: 1 });

  close(layout.arenaCss.height, 700);
  close(layout.arenaCss.width, 700 * (16 / 9));
  assert.ok(layout.arenaCss.x > 0);
  close(layout.arenaCss.y, 0);
  assert.strictEqual(layout.tooSmall, false);
  assert.strictEqual(layout.labelFontCss, AlphasharkLayout.LABEL_FONT_MAX_CSS);
});

test('small or empty stages are flagged tooSmall and use minimum readable font', function () {
  const tiny = AlphasharkLayout.computeLayout({ width: 360, height: 240, dpr: 1 });
  close(tiny.arenaCss.width, 360);
  close(tiny.arenaCss.height, 202.5);
  assert.strictEqual(tiny.tooSmall, true);
  assert.strictEqual(tiny.labelFontCss, AlphasharkLayout.LABEL_FONT_MIN_CSS);
  assert.ok(tiny.minPlayableWidth > 360);

  const empty = AlphasharkLayout.computeLayout({ width: 0, height: 0, dpr: 2 });
  assert.strictEqual(empty.tooSmall, true);
  assert.strictEqual(empty.backingWidth, 1);
  assert.strictEqual(empty.backingHeight, 1);
});

test('the minimum playable width reaches the minimum label font', function () {
  const layout = AlphasharkLayout.computeLayout({
    width: AlphasharkLayout.MIN_PLAYABLE_WIDTH,
    height: 500,
    dpr: 1
  });
  assert.strictEqual(layout.tooSmall, false);
  close(layout.labelFontCss, AlphasharkLayout.LABEL_FONT_MIN_CSS, 0.02);
});

test('caps excessive DPR and invalid values fall back safely', function () {
  const huge = AlphasharkLayout.computeLayout({ width: 200, height: 100, dpr: 10 });
  assert.strictEqual(huge.dpr, 3);
  assert.strictEqual(huge.backingWidth, 600);

  const bad = AlphasharkLayout.computeLayout({ width: 200, height: 100, dpr: -5 });
  assert.strictEqual(bad.dpr, 1);
  assert.strictEqual(bad.tooSmall, true);
});

test('CSS and logical point mappings round-trip', function () {
  const layout = AlphasharkLayout.computeLayout({ width: 800, height: 600, dpr: 2 });
  const css = AlphasharkLayout.toCssPoint(layout, 600, 337.5);
  close(css.x, 400);
  close(css.y, 75 + 225);

  const logical = AlphasharkLayout.toLogicalPoint(layout, css.x, css.y);
  close(logical.x, 600);
  close(logical.y, 337.5);

  const start = AlphasharkLayout.toCssPoint(layout, 0, 0);
  close(start.x, 0);
  close(start.y, 75);
});

test('lanes are evenly spaced and out-of-range lanes clamp safely', function () {
  const layout = AlphasharkLayout.computeLayout({ width: 800, height: 600, dpr: 1 });
  const first = AlphasharkLayout.laneGeometry(layout, 0);
  const second = AlphasharkLayout.laneGeometry(layout, 1);
  const last = AlphasharkLayout.laneGeometry(layout, 3);

  assert.strictEqual(first.index, 0);
  assert.strictEqual(last.index, 3);
  close(second.centerY - first.centerY, (last.centerY - first.centerY) / 3);
  assert.strictEqual(AlphasharkLayout.normalizeLane(-4, 4), 0);
  assert.strictEqual(AlphasharkLayout.normalizeLane(99, 4), 3);
  assert.strictEqual(AlphasharkLayout.normalizeLane('bad', 4), 0);
});

test('shark layout moves left to right and keeps labels inside the arena', function () {
  const layout = AlphasharkLayout.computeLayout({ width: 800, height: 600, dpr: 1 });
  const labelWidth = AlphasharkLayout.labelWidthForText(110);
  const start = AlphasharkLayout.sharkLayout(layout, { progress: 0, lane: 0 }, labelWidth);
  const middle = AlphasharkLayout.sharkLayout(layout, { progress: 0.5, lane: 0 }, labelWidth);
  const end = AlphasharkLayout.sharkLayout(layout, { progress: 1, lane: 0 }, labelWidth);

  assert.ok(start.x < middle.x && middle.x < end.x);
  close(start.x, 20 + 210 / 2);
  close(end.x, 1200 - 20 - 210 / 2);
  assert.ok(start.label.x >= 4);
  assert.ok(start.label.x + start.label.width <= 1200 - 4);
  assert.ok(end.label.x >= 4);
  assert.ok(end.label.x + end.label.width <= 1200 - 4);
});

test('labels sit above sharks and stay inside their lane even at the minimum size', function () {
  const layout = AlphasharkLayout.computeLayout({
    width: AlphasharkLayout.MIN_PLAYABLE_WIDTH,
    height: 500,
    dpr: 1
  });
  const labelWidth = AlphasharkLayout.labelWidthForText(120);

  for (let lane = 0; lane < AlphasharkLayout.LANE_COUNT; lane++) {
    const placed = AlphasharkLayout.sharkLayout(layout, { progress: 0.5, lane: lane }, labelWidth);
    const laneBox = AlphasharkLayout.laneGeometry(layout, lane);
    const sharkTop = placed.y - placed.height / 2;
    const sharkBottom = placed.y + placed.height / 2;

    assert.ok(placed.label.y >= laneBox.top - 0.01,
              'label stays below the HUD / lane top for lane ' + lane);
    assert.ok(placed.label.y + placed.label.height <= sharkTop,
              'label stays above the shark for lane ' + lane);
    assert.ok(sharkBottom <= laneBox.top + laneBox.height + 0.01,
              'shark stays inside its lane for lane ' + lane);
    assert.ok(sharkBottom <= AlphasharkLayout.LOGICAL_HEIGHT -
              AlphasharkLayout.BOTTOM_PADDING_LOGICAL);
  }
});

test('shark progress outside 0..1 is clamped', function () {
  const layout = AlphasharkLayout.computeLayout({ width: 800, height: 600, dpr: 1 });
  const before = AlphasharkLayout.sharkLayout(layout, { progress: -2, lane: 1 }, 100);
  const start = AlphasharkLayout.sharkLayout(layout, { progress: 0, lane: 1 }, 100);
  const after = AlphasharkLayout.sharkLayout(layout, { progress: 5, lane: 1 }, 100);
  const end = AlphasharkLayout.sharkLayout(layout, { progress: 1, lane: 1 }, 100);
  close(before.x, start.x);
  close(after.x, end.x);
});

test('solution counts map to the five existing-palette color tiers', function () {
  const tiers = [1, 2, 3, 4, 5, 9].map(function (count) {
    return AlphasharkLayout.solutionTier(count);
  });
  assert.deepStrictEqual(tiers.map(function (tier) { return tier.tier; }),
                         [1, 2, 3, 4, 5, 5]);
  assert.deepStrictEqual(tiers.map(function (tier) { return tier.color; }),
                         ['palegreen', 'khaki', 'salmon', 'plum', 'crimson', 'crimson']);
  assert.deepStrictEqual(AlphasharkLayout.solutionTier(0), {
    tier: 1, key: 'one', color: 'palegreen'
  });
});
