// Alphashark pure layout and scale helpers (#940).
//
// No DOM or Canvas access here: the renderer uses these calculations so pixel
// mapping, letterboxing, lanes, labels, and the readable-size threshold can be
// tested in Node. The logical playfield is always 1200 x 675 (16:9); the
// renderer maps it into the largest 16:9 rectangle that fits the available
// stage.
var AlphasharkLayout = (function () {
  var LOGICAL_WIDTH = 1200;
  var LOGICAL_HEIGHT = 675;
  var ASPECT_RATIO = LOGICAL_WIDTH / LOGICAL_HEIGHT; // 16:9
  var LANE_COUNT = 4;
  var HUD_HEIGHT_LOGICAL = 54;
  var BOTTOM_PADDING_LOGICAL = 16;
  var SHARK_WIDTH = 210;
  var SHARK_HEIGHT = 100;
  var SHARK_MARGIN = 20;
  var LABEL_FONT_LOGICAL = 32;
  var LABEL_FONT_MIN_CSS = 13;
  var LABEL_FONT_MAX_CSS = 26;
  var LABEL_PADDING_X_LOGICAL = 12;
  var LABEL_PADDING_Y_LOGICAL = 6;
  var LABEL_GAP_LOGICAL = 6;
  var LABEL_MIN_WIDTH_LOGICAL = 56;
  var MAX_DPR = 3;

  // Derived: the arena width at which the natural label font first reaches the
  // readable minimum. Below this, the renderer shows the expand-panel prompt.
  var MIN_PLAYABLE_WIDTH = Math.ceil(
    LOGICAL_WIDTH * LABEL_FONT_MIN_CSS / LABEL_FONT_LOGICAL
  );

  // Five tiers: 1, 2, 3, 4, and 5+ solutions. Colors come from the existing
  // quiz answer palette in core.xerafin.js (colorAnswers).
  var TIER_COLORS = ['palegreen', 'khaki', 'salmon', 'plum', 'crimson'];
  var TIER_KEYS = ['one', 'two', 'three', 'four', 'five-plus'];

  function finiteNonNegative(value, fallback) {
    var n = Number(value);
    if (!isFinite(n) || n < 0) { return fallback; }
    return n;
  }

  function clamp(value, min, max) {
    if (value < min) { return min; }
    if (value > max) { return max; }
    return value;
  }

  function computeLayout(options) {
    options = options || {};
    var cssWidth = finiteNonNegative(options.width, 0);
    var cssHeight = finiteNonNegative(options.height, 0);
    var dprInput = Number(options.dpr);
    var dpr = (isFinite(dprInput) && dprInput > 0)
      ? Math.min(dprInput, MAX_DPR) : 1;

    var arenaWidth = Math.max(0, Math.min(cssWidth, cssHeight * ASPECT_RATIO));
    var arenaHeight = arenaWidth / ASPECT_RATIO;
    var scale = arenaWidth / LOGICAL_WIDTH;
    var offsetX = (cssWidth - arenaWidth) / 2;
    var offsetY = (cssHeight - arenaHeight) / 2;

    var naturalFont = scale > 0 ? LABEL_FONT_LOGICAL * scale : 0;
    var labelFontCss = clamp(naturalFont, LABEL_FONT_MIN_CSS, LABEL_FONT_MAX_CSS);
    var labelFontLogical = scale > 0 ? labelFontCss / scale : LABEL_FONT_LOGICAL;
    var tooSmall = cssWidth <= 0 || cssHeight <= 0 ||
                   arenaWidth < MIN_PLAYABLE_WIDTH;

    return {
      cssWidth: cssWidth,
      cssHeight: cssHeight,
      dpr: dpr,
      backingWidth: Math.max(1, Math.round(cssWidth * dpr)),
      backingHeight: Math.max(1, Math.round(cssHeight * dpr)),
      logicalWidth: LOGICAL_WIDTH,
      logicalHeight: LOGICAL_HEIGHT,
      aspectRatio: ASPECT_RATIO,
      arenaCss: {
        x: offsetX,
        y: offsetY,
        width: arenaWidth,
        height: arenaHeight
      },
      scale: scale,
      laneCount: LANE_COUNT,
      hudHeightLogical: HUD_HEIGHT_LOGICAL,
      labelFontCss: labelFontCss,
      labelFontLogical: labelFontLogical,
      minPlayableWidth: MIN_PLAYABLE_WIDTH,
      tooSmall: tooSmall
    };
  }

  function toCssPoint(layout, logicalX, logicalY) {
    if (!layout) { return { x: 0, y: 0 }; }
    return {
      x: layout.arenaCss.x + logicalX * layout.scale,
      y: layout.arenaCss.y + logicalY * layout.scale
    };
  }

  function toLogicalPoint(layout, cssX, cssY) {
    if (!layout || layout.scale <= 0) { return { x: 0, y: 0 }; }
    return {
      x: (cssX - layout.arenaCss.x) / layout.scale,
      y: (cssY - layout.arenaCss.y) / layout.scale
    };
  }

  function normalizeLane(lane, laneCount) {
    var count = laneCount || LANE_COUNT;
    var n = Number(lane);
    if (!isFinite(n) || Math.floor(n) !== n) { return 0; }
    return clamp(n, 0, count - 1);
  }

  function laneGeometry(layout, lane) {
    var count = (layout && layout.laneCount) || LANE_COUNT;
    var index = normalizeLane(lane, count);
    var top = HUD_HEIGHT_LOGICAL;
    var usable = LOGICAL_HEIGHT - HUD_HEIGHT_LOGICAL - BOTTOM_PADDING_LOGICAL;
    var height = usable / count;
    return {
      index: index,
      top: top + index * height,
      height: height,
      centerY: top + (index + 0.5) * height
    };
  }

  function labelWidthForText(measuredTextWidthLogical) {
    var width = Number(measuredTextWidthLogical);
    if (!isFinite(width) || width < 0) { width = 0; }
    return Math.max(LABEL_MIN_WIDTH_LOGICAL,
                    width + LABEL_PADDING_X_LOGICAL * 2);
  }

  // Place a shark and its runtime alphagram tag in logical coordinates.
  // shark: { progress (0..1), lane }
  // labelWidthLogical: measured text width plus padding, or a fixed width.
  function sharkLayout(layout, shark, labelWidthLogical) {
    layout = layout || computeLayout({ width: 0, height: 0 });
    shark = shark || {};
    var progress = Number(shark.progress);
    if (!isFinite(progress)) { progress = 0; }
    progress = clamp(progress, 0, 1);

    var lane = normalizeLane(shark.lane, layout.laneCount);
    var laneBox = laneGeometry(layout, lane);
    var labelWidth = Number(labelWidthLogical);
    if (!isFinite(labelWidth) || labelWidth <= 0) {
      labelWidth = LABEL_MIN_WIDTH_LOGICAL;
    }
    labelWidth = Math.min(labelWidth, LOGICAL_WIDTH - 8);

    var labelHeight = layout.labelFontLogical + LABEL_PADDING_Y_LOGICAL * 2;
    var groupHeight = labelHeight + LABEL_GAP_LOGICAL + SHARK_HEIGHT;
    var groupTop = laneBox.top + Math.max(0, (laneBox.height - groupHeight) / 2);

    var startX = SHARK_MARGIN + SHARK_WIDTH / 2;
    var endX = LOGICAL_WIDTH - SHARK_MARGIN - SHARK_WIDTH / 2;
    var x = startX + progress * (endX - startX);
    var centerY = groupTop + labelHeight + LABEL_GAP_LOGICAL + SHARK_HEIGHT / 2;

    var labelX = clamp(x - labelWidth / 2, 4, LOGICAL_WIDTH - labelWidth - 4);
    var labelY = groupTop;

    return {
      lane: lane,
      progress: progress,
      x: x,
      y: centerY,
      width: SHARK_WIDTH,
      height: SHARK_HEIGHT,
      label: {
        x: labelX,
        y: labelY,
        width: labelWidth,
        height: labelHeight,
        fontLogical: layout.labelFontLogical,
        fontCss: layout.labelFontCss
      }
    };
  }

  function solutionTier(count) {
    var n = Number(count);
    if (!isFinite(n) || n <= 1) { n = 1; }
    var tier = Math.min(5, Math.max(1, Math.floor(n)));
    return {
      tier: tier,
      key: TIER_KEYS[tier - 1],
      color: TIER_COLORS[tier - 1]
    };
  }

  return {
    LOGICAL_WIDTH: LOGICAL_WIDTH,
    LOGICAL_HEIGHT: LOGICAL_HEIGHT,
    ASPECT_RATIO: ASPECT_RATIO,
    LANE_COUNT: LANE_COUNT,
    HUD_HEIGHT_LOGICAL: HUD_HEIGHT_LOGICAL,
    BOTTOM_PADDING_LOGICAL: BOTTOM_PADDING_LOGICAL,
    SHARK_WIDTH: SHARK_WIDTH,
    SHARK_HEIGHT: SHARK_HEIGHT,
    LABEL_FONT_LOGICAL: LABEL_FONT_LOGICAL,
    LABEL_FONT_MIN_CSS: LABEL_FONT_MIN_CSS,
    LABEL_FONT_MAX_CSS: LABEL_FONT_MAX_CSS,
    LABEL_PADDING_X_LOGICAL: LABEL_PADDING_X_LOGICAL,
    LABEL_PADDING_Y_LOGICAL: LABEL_PADDING_Y_LOGICAL,
    LABEL_GAP_LOGICAL: LABEL_GAP_LOGICAL,
    MIN_PLAYABLE_WIDTH: MIN_PLAYABLE_WIDTH,
    TIER_COLORS: TIER_COLORS.slice(),
    computeLayout: computeLayout,
    toCssPoint: toCssPoint,
    toLogicalPoint: toLogicalPoint,
    normalizeLane: normalizeLane,
    laneGeometry: laneGeometry,
    labelWidthForText: labelWidthForText,
    sharkLayout: sharkLayout,
    solutionTier: solutionTier
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { AlphasharkLayout: AlphasharkLayout };
}
