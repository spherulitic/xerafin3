// Alphashark Canvas 2D renderer (#940).
//
// This file owns pixels only. It reads engine snapshots (or a preview snapshot)
// and draws the arena, vessel, sharks, runtime alphagram tags, tier/count
// indicators, and HUD. It never mutates engine or quiz state.
(function () {
  var Layout = (typeof AlphasharkLayout !== 'undefined')
    ? AlphasharkLayout
    : require('./alphasharkLayout.js').AlphasharkLayout;

  var TIER_STYLES = {
    palegreen: { fill: '#98fb98', dark: '#3f7f4c', light: '#dcffdc' },
    khaki: { fill: '#f0e68c', dark: '#857b34', light: '#fff8c4' },
    salmon: { fill: '#fa8072', dark: '#8e4037', light: '#ffd1c8' },
    plum: { fill: '#dda0dd', dark: '#744374', light: '#f8dcf8' },
    crimson: { fill: '#dc143c', dark: '#700a1e', light: '#ff8fa3' }
  };

  function emptySnapshot() {
    return {
      status: 'ready',
      lives: 3,
      score: 0,
      streak: 0,
      sharks: [],
      finished: []
    };
  }

  function labelFont(px) {
    return '700 ' + px + 'px "Courier New", Courier, monospace';
  }

  function hudFont(px) {
    return '700 ' + px + 'px Montserrat, Arial, sans-serif';
  }

  function isFiniteNumber(value) {
    return typeof value === 'number' && isFinite(value);
  }

  function roundedRectPath(ctx, x, y, width, height, radius) {
    var r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function getRequestAnimationFrame(options) {
    if (typeof options.requestAnimationFrame === 'function') {
      return options.requestAnimationFrame;
    }
    if (typeof requestAnimationFrame === 'function') {
      return function (cb) { return requestAnimationFrame(cb); };
    }
    return function (cb) {
      return setTimeout(function () { cb(Date.now()); }, 16);
    };
  }

  function getCancelAnimationFrame(options) {
    if (typeof options.cancelAnimationFrame === 'function') {
      return options.cancelAnimationFrame;
    }
    if (typeof cancelAnimationFrame === 'function') {
      return function (id) { cancelAnimationFrame(id); };
    }
    return function (id) { clearTimeout(id); };
  }

  function getResizeObserver(options) {
    if (typeof options.ResizeObserver === 'function') {
      return options.ResizeObserver;
    }
    if (typeof ResizeObserver === 'function') {
      return ResizeObserver;
    }
    return null;
  }

  function AlphasharkRenderer(canvas, options) {
    options = options || {};
    this.canvas = canvas || null;
    this.container = options.container || (canvas && canvas.parentNode) || null;
    this.ctx = (this.canvas && typeof this.canvas.getContext === 'function')
      ? this.canvas.getContext('2d') : null;
    this.snapshotProvider = (typeof options.getSnapshot === 'function')
      ? options.getSnapshot : null;
    this.onFrame = (typeof options.onFrame === 'function') ? options.onFrame : null;
    this.onTooSmallChange = (typeof options.onTooSmallChange === 'function')
      ? options.onTooSmallChange : null;
    this.previewSnapshot = null;
    this.layout = Layout.computeLayout({ width: 0, height: 0, dpr: 1 });
    this.running = false;
    this.destroyed = false;
    this.rafId = null;
    this.lastNow = null;
    this._lastTooSmall = null;
    this._resizeObserver = null;
    this._raf = getRequestAnimationFrame(options);
    this._caf = getCancelAnimationFrame(options);
    this._ResizeObserver = getResizeObserver(options);
    this._boundTick = this._tick.bind(this);
    this._boundWindowResize = this.resize.bind(this);

    this.resize();
  }

  AlphasharkRenderer.prototype = {
    constructor: AlphasharkRenderer,

    setSnapshotProvider: function (provider) {
      this.snapshotProvider = (typeof provider === 'function') ? provider : null;
    },

    setFrameHook: function (hook) {
      this.onFrame = (typeof hook === 'function') ? hook : null;
    },

    // Dev/manual preview hook: pass a synthetic snapshot (same shape as
    // engine.getSnapshot()) or null to return to the live provider.
    setPreviewSnapshot: function (snapshot) {
      this.previewSnapshot = snapshot || null;
    },

    clearPreviewSnapshot: function () {
      this.previewSnapshot = null;
    },

    getSnapshot: function () {
      if (this.previewSnapshot) { return this.previewSnapshot; }
      if (this.snapshotProvider) {
        var snapshot = this.snapshotProvider();
        if (snapshot) { return snapshot; }
      }
      return emptySnapshot();
    },

    _devicePixelRatio: function () {
      if (typeof window !== 'undefined' && isFiniteNumber(window.devicePixelRatio) &&
          window.devicePixelRatio > 0) {
        return window.devicePixelRatio;
      }
      return 1;
    },

    resize: function (width, height, dpr) {
      if (this.destroyed) { return this.layout; }
      if (!isFiniteNumber(width) || !isFiniteNumber(height)) {
        if (this.container) {
          width = Number(this.container.clientWidth) || 0;
          height = Number(this.container.clientHeight) || 0;
        }
        else if (this.canvas) {
          width = Number(this.canvas.clientWidth) || 0;
          height = Number(this.canvas.clientHeight) || 0;
        }
        else {
          width = 0;
          height = 0;
        }
      }
      if (!isFiniteNumber(dpr)) { dpr = this._devicePixelRatio(); }
      this.layout = Layout.computeLayout({ width: width, height: height, dpr: dpr });
      if (this.canvas) {
        this.canvas.width = this.layout.backingWidth;
        this.canvas.height = this.layout.backingHeight;
      }
      if (this._lastTooSmall !== this.layout.tooSmall) {
        this._lastTooSmall = this.layout.tooSmall;
        if (this.onTooSmallChange) { this.onTooSmallChange(this.layout.tooSmall, this.layout); }
      }
      return this.layout;
    },

    start: function () {
      if (this.running || this.destroyed || !this.ctx) { return false; }
      this.running = true;
      if (typeof window !== 'undefined' && window.addEventListener) {
        window.addEventListener('resize', this._boundWindowResize);
      }
      if (this._ResizeObserver && this.container) {
        var self = this;
        this._resizeObserver = new this._ResizeObserver(function () { self.resize(); });
        this._resizeObserver.observe(this.container);
      }
      this.resize();
      this.lastNow = null;
      this.rafId = this._raf(this._boundTick);
      return true;
    },

    stop: function () {
      if (!this.running) { return; }
      this.running = false;
      if (this.rafId !== null) {
        this._caf(this.rafId);
        this.rafId = null;
      }
      this.lastNow = null;
      if (typeof window !== 'undefined' && window.removeEventListener) {
        window.removeEventListener('resize', this._boundWindowResize);
      }
      if (this._resizeObserver) {
        this._resizeObserver.disconnect();
        this._resizeObserver = null;
      }
    },

    destroy: function () {
      if (this.destroyed) { return; }
      this.stop();
      this.destroyed = true;
      this.previewSnapshot = null;
      this.onFrame = null;
      this.snapshotProvider = null;
      this.onTooSmallChange = null;
      this._lastSnapshot = null;
    },

    _tick: function (now) {
      if (!this.running) { return; }
      var dt = 0;
      if (this.lastNow !== null) {
        dt = Math.max(0, Math.min(100, now - this.lastNow));
      }
      this.lastNow = now;
      if (this.onFrame) {
        try { this.onFrame(dt, now, this); }
        catch (e) {
          if (typeof console !== 'undefined' && console.error) {
            console.error('Alphashark frame hook failed', e);
          }
        }
      }
      this.render(now);
      if (this.running) {
        this.rafId = this._raf(this._boundTick);
      }
    },

    render: function (now) {
      if (!this.ctx || !this.canvas) { return; }
      if (!isFiniteNumber(now)) { now = Date.now(); }
      var snapshot = this.getSnapshot();
      this._lastSnapshot = snapshot;
      this._draw(snapshot, now);
    },

    _draw: function (snapshot, now) {
      var ctx = this.ctx;
      var canvas = this.canvas;
      var layout = this.layout;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#04131c';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      if (!layout || layout.arenaCss.width <= 0 || layout.arenaCss.height <= 0 ||
          layout.scale <= 0) {
        return;
      }

      var arena = layout.arenaCss;
      var dpr = layout.dpr;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.beginPath();
      ctx.rect(arena.x, arena.y, arena.width, arena.height);
      ctx.clip();

      ctx.setTransform(dpr * layout.scale, 0, 0, dpr * layout.scale,
                       dpr * arena.x, dpr * arena.y);
      this._drawBackground(ctx, now);
      this._drawVessel(ctx, now);
      this._drawSharks(ctx, snapshot, now, layout);
      this._drawHud(ctx, snapshot, layout);
      ctx.restore();
    },

    _drawBackground: function (ctx, now) {
      var width = Layout.LOGICAL_WIDTH;
      var height = Layout.LOGICAL_HEIGHT;
      var gradient = ctx.createLinearGradient(0, 0, 0, height);
      gradient.addColorStop(0, '#062f44');
      gradient.addColorStop(0.55, '#0a5a73');
      gradient.addColorStop(1, '#062c3c');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);

      // Soft light shafts from the surface.
      ctx.save();
      ctx.fillStyle = 'rgba(190, 244, 255, 0.08)';
      ctx.beginPath();
      ctx.moveTo(90, 0);
      ctx.lineTo(220, 0);
      ctx.lineTo(430, height);
      ctx.lineTo(230, height);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(760, 0);
      ctx.lineTo(840, 0);
      ctx.lineTo(990, height);
      ctx.lineTo(850, height);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Gentle wave lines give the idle arena some life.
      ctx.save();
      ctx.strokeStyle = 'rgba(190, 244, 255, 0.10)';
      ctx.lineWidth = 2;
      for (var i = 0; i < 5; i++) {
        var y = 150 + i * 100;
        ctx.beginPath();
        for (var x = 0; x <= width; x += 40) {
          var wave = Math.sin((x / 120) + (now / 1400) + i) * 7;
          if (x === 0) { ctx.moveTo(x, y + wave); }
          else { ctx.lineTo(x, y + wave); }
        }
        ctx.stroke();
      }
      ctx.restore();

      // Seabed shadow.
      ctx.save();
      ctx.fillStyle = '#041a25';
      ctx.beginPath();
      ctx.moveTo(0, height);
      ctx.lineTo(0, height - 28);
      ctx.quadraticCurveTo(260, height - 56, 520, height - 30);
      ctx.quadraticCurveTo(820, height - 2, width, height - 36);
      ctx.lineTo(width, height);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    },

    _drawVessel: function (ctx, now) {
      var width = Layout.LOGICAL_WIDTH;
      var centerY = Layout.LOGICAL_HEIGHT / 2;
      var x = width - 68;
      var bob = Math.sin(now / 900) * 3;

      ctx.save();
      ctx.translate(x, centerY + bob);

      // Hull, facing left toward the incoming sharks.
      ctx.beginPath();
      ctx.moveTo(-58, 0);
      ctx.quadraticCurveTo(-28, -34, 26, -28);
      ctx.quadraticCurveTo(56, -20, 66, 0);
      ctx.quadraticCurveTo(56, 22, 24, 28);
      ctx.quadraticCurveTo(-28, 34, -58, 0);
      ctx.closePath();
      ctx.fillStyle = '#8fa9bb';
      ctx.strokeStyle = '#061720';
      ctx.lineWidth = 5;
      ctx.fill();
      ctx.stroke();

      // Conning tower and window.
      ctx.beginPath();
      ctx.moveTo(-14, -28);
      ctx.lineTo(-4, -50);
      ctx.lineTo(26, -50);
      ctx.lineTo(36, -28);
      ctx.closePath();
      ctx.fillStyle = '#6f8b9e';
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(10, 0, 16, 0, Math.PI * 2);
      ctx.fillStyle = '#c8f4ff';
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(10, 0, 9, 0, Math.PI * 2);
      ctx.fillStyle = '#3d91aa';
      ctx.fill();

      // Tail fin.
      ctx.beginPath();
      ctx.moveTo(54, 0);
      ctx.lineTo(80, -22);
      ctx.lineTo(76, 0);
      ctx.lineTo(80, 22);
      ctx.closePath();
      ctx.fillStyle = '#6f8b9e';
      ctx.fill();
      ctx.stroke();

      // A quiet defense glow at the bow.
      ctx.beginPath();
      ctx.arc(-62, 0, 20, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(190, 244, 255, 0.16)';
      ctx.fill();

      ctx.restore();
    },

    _drawSharks: function (ctx, snapshot, now, layout) {
      var sharks = (snapshot && Array.isArray(snapshot.sharks)) ? snapshot.sharks : [];
      for (var i = 0; i < sharks.length; i++) {
        var shark = sharks[i];
        if (!shark || !shark.alpha) { continue; }
        var remaining = (shark.remaining && Array.isArray(shark.remaining))
          ? shark.remaining : [];
        var answers = (shark.answers && Array.isArray(shark.answers)) ? shark.answers : [];
        var typed = (shark.typedAnswers && Array.isArray(shark.typedAnswers))
          ? shark.typedAnswers : [];
        var total = answers.length || (remaining.length + typed.length);
        if (total < 1) { total = 1; }
        var remainingCount = Math.min(total, remaining.length);
        var tier = Layout.solutionTier(total);
        var style = TIER_STYLES[tier.color] || TIER_STYLES.palegreen;
        var fontLogical = layout.labelFontLogical;
        var countFontLogical = fontLogical * 0.8;
        var gap = fontLogical * 0.45;
        var badgePad = countFontLogical * 0.35;
        var countText = remainingCount + '/' + total;

        ctx.save();
        ctx.font = labelFont(fontLogical);
        var alphaWidth = ctx.measureText(shark.alpha).width;
        ctx.font = labelFont(countFontLogical);
        var countWidth = ctx.measureText(countText).width;
        var contentWidth = alphaWidth + gap + countWidth + badgePad * 2;
        var labelWidth = Layout.labelWidthForText(contentWidth);
        var placed = Layout.sharkLayout(layout, shark, labelWidth);

        this._drawSharkBody(ctx, placed.x, placed.y, style, now, shark.id || i);
        this._drawSharkLabel(ctx, placed, shark.alpha, countText, style,
                             alphaWidth, countWidth, gap, badgePad, fontLogical,
                             countFontLogical);
        ctx.restore();
      }
    },

    _drawSharkBody: function (ctx, x, y, style, now, phaseSeed) {
      var sway = Math.sin(now / 180 + (Number(phaseSeed) || 0)) * 5;

      ctx.save();
      ctx.translate(x, y);
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#061720';
      ctx.lineWidth = 4;

      // Tail.
      ctx.beginPath();
      ctx.moveTo(-72, 0);
      ctx.lineTo(-114, -30 + sway);
      ctx.lineTo(-98, sway * 0.4);
      ctx.lineTo(-112, 30 + sway);
      ctx.closePath();
      ctx.fillStyle = style.dark;
      ctx.fill();
      ctx.stroke();

      // Main body, facing right toward the vessel.
      ctx.beginPath();
      ctx.moveTo(105, 0);
      ctx.quadraticCurveTo(74, -38, 30, -44);
      ctx.quadraticCurveTo(-16, -48, -52, -30);
      ctx.quadraticCurveTo(-84, -14, -78, 0);
      ctx.quadraticCurveTo(-84, 14, -52, 30);
      ctx.quadraticCurveTo(-16, 48, 30, 44);
      ctx.quadraticCurveTo(74, 38, 105, 0);
      ctx.closePath();
      ctx.fillStyle = style.fill;
      ctx.fill();
      ctx.stroke();

      // Dorsal fin.
      ctx.beginPath();
      ctx.moveTo(-12, -44);
      ctx.quadraticCurveTo(10, -74, 36, -78);
      ctx.quadraticCurveTo(28, -54, 28, -42);
      ctx.closePath();
      ctx.fillStyle = style.fill;
      ctx.fill();
      ctx.stroke();

      // Belly highlight.
      ctx.beginPath();
      ctx.moveTo(86, 8);
      ctx.quadraticCurveTo(40, 34, -12, 34);
      ctx.quadraticCurveTo(-46, 30, -62, 16);
      ctx.quadraticCurveTo(-30, 27, 8, 26);
      ctx.quadraticCurveTo(46, 24, 86, 8);
      ctx.closePath();
      ctx.fillStyle = style.light;
      ctx.globalAlpha = 0.55;
      ctx.fill();
      ctx.globalAlpha = 1;

      // Eye.
      ctx.beginPath();
      ctx.arc(64, -15, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(67, -15, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#061720';
      ctx.fill();

      // Gill marks and mouth.
      ctx.strokeStyle = 'rgba(6, 23, 32, 0.55)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(38, -12);
      ctx.quadraticCurveTo(32, 0, 38, 14);
      ctx.moveTo(26, -8);
      ctx.quadraticCurveTo(21, 2, 26, 12);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(100, 3);
      ctx.quadraticCurveTo(88, 12, 78, 8);
      ctx.stroke();

      // Pectoral fin.
      ctx.beginPath();
      ctx.moveTo(8, 30);
      ctx.lineTo(-10, 58);
      ctx.lineTo(30, 42);
      ctx.closePath();
      ctx.fillStyle = style.dark;
      ctx.fill();
      ctx.stroke();

      ctx.restore();
    },

    _drawSharkLabel: function (ctx, placed, alpha, countText, style,
                              alphaWidth, countWidth, gap, badgePad,
                              fontLogical, countFontLogical) {
      var label = placed.label;
      var rad = Math.min(10, label.height / 2);

      ctx.save();
      roundedRectPath(ctx, label.x, label.y, label.width, label.height, rad);
      ctx.fillStyle = 'rgba(3, 14, 22, 0.92)';
      ctx.fill();
      ctx.strokeStyle = style.fill;
      ctx.lineWidth = 3;
      ctx.stroke();

      var contentWidth = alphaWidth + gap + countWidth + badgePad * 2;
      var innerX = label.x + (label.width - contentWidth) / 2;
      var centerY = label.y + label.height / 2;

      ctx.font = labelFont(fontLogical);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f4fbff';
      ctx.fillText(alpha, innerX, centerY + 1);

      var badgeX = innerX + alphaWidth + gap;
      var badgeH = countFontLogical + badgePad * 2;
      var badgeY = centerY - badgeH / 2;
      roundedRectPath(ctx, badgeX, badgeY, countWidth + badgePad * 2, badgeH,
                      badgeH / 2);
      ctx.fillStyle = style.fill;
      ctx.fill();
      ctx.strokeStyle = style.dark;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = labelFont(countFontLogical);
      ctx.fillStyle = '#061720';
      ctx.textAlign = 'center';
      ctx.fillText(countText, badgeX + (countWidth + badgePad * 2) / 2,
                   centerY + 1);
      ctx.restore();
    },

    _drawHud: function (ctx, snapshot, layout) {
      var lives = (snapshot && isFiniteNumber(Number(snapshot.lives)))
        ? Number(snapshot.lives) : 0;
      var score = (snapshot && isFiniteNumber(Number(snapshot.score)))
        ? Number(snapshot.score) : 0;
      var streak = (snapshot && isFiniteNumber(Number(snapshot.streak)))
        ? Number(snapshot.streak) : 0;
      var hudHeight = layout.hudHeightLogical;
      var fontLogical = layout.labelFontLogical;

      ctx.save();
      ctx.fillStyle = 'rgba(3, 14, 22, 0.72)';
      ctx.fillRect(0, 0, Layout.LOGICAL_WIDTH, hudHeight);
      ctx.fillStyle = 'rgba(190, 244, 255, 0.24)';
      ctx.fillRect(0, hudHeight - 2, Layout.LOGICAL_WIDTH, 2);

      ctx.font = hudFont(fontLogical);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f4fbff';
      var y = hudHeight / 2 + 1;
      ctx.fillText('LIVES ' + lives, 18, y);
      ctx.fillText('SCORE ' + score, 240, y);
      ctx.fillText('STREAK ' + streak, 520, y);
      ctx.restore();
    }
  };

  AlphasharkRenderer.emptySnapshot = emptySnapshot;
  AlphasharkRenderer.TIER_STYLES = TIER_STYLES;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { AlphasharkRenderer: AlphasharkRenderer };
  }
  if (typeof window !== 'undefined') {
    window.AlphasharkRenderer = AlphasharkRenderer;
  }
})();
