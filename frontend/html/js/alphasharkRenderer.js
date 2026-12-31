// Alphashark Canvas 2D renderer (#940).
//
// This file owns pixels only. It reads engine snapshots (or a preview snapshot)
// and draws the arena, vessel, sharks, runtime alphagram tags, tier/count
// indicators, and HUD. It never mutates engine or quiz state.
(function () {
  // Sibling scripts in the Apps group load in parallel, so resolve these
  // lazily when the renderer is constructed rather than at script-eval time.
  // Node tests use require(); browsers use the globals declared by the sibling
  // scripts.
  var Layout = null;
  var Manifest = null;

  function ensureDependencies() {
    if (!Layout) {
      if (typeof AlphasharkLayout !== 'undefined') {
        Layout = AlphasharkLayout;
      }
      else if (typeof require === 'function') {
        Layout = require('./alphasharkLayout.js').AlphasharkLayout;
      }
      else {
        throw new Error('AlphasharkLayout is not loaded');
      }
    }
    if (!Manifest) {
      if (typeof ALPHASHARK_ASSET_MANIFEST !== 'undefined') {
        Manifest = ALPHASHARK_ASSET_MANIFEST;
      }
      else if (typeof require === 'function') {
        Manifest = require('./alphasharkAssets.js').ALPHASHARK_ASSET_MANIFEST;
      }
      else {
        Manifest = {};
      }
    }
  }

  var TIER_STYLES = {
    azure: { fill: '#f0ffff', dark: '#3d6f76', light: '#ffffff' },
    plum: { fill: '#dda0dd', dark: '#744374', light: '#f8dcf8' },
    palegreen: { fill: '#98fb98', dark: '#3f7f4c', light: '#dcffdc' },
    yellowgreen: { fill: '#9acd32', dark: '#516e17', light: '#d9f0a3' },
    crimson: { fill: '#dc143c', dark: '#700a1e', light: '#ff8fa3' }
  };

  // Species variety is visual only (#995). Alphagram length picks the pool;
  // shark id rotates deterministically inside each pool.
  var SPECIES_BUCKETS = {
    short: ['jellyfish', 'pufferfish', 'stingray'],
    long: ['shark', 'anglerfish', 'barracuda', 'garpike',
           'lionfish', 'pufferfish', 'stingray'],
    eight: ['shark', 'anglerfish', 'barracuda', 'garpike',
            'lionfish', 'octopus', 'pufferfish', 'stingray']
  };

  var SPECIES_BITE_WORDING = {
    shark: { name: 'Shark', action: 'Bite' },
    anglerfish: { name: 'Anglerfish', action: 'Bite' },
    barracuda: { name: 'Barracuda', action: 'Bite' },
    garpike: { name: 'Garpike', action: 'Bite' },
    jellyfish: { name: 'Jellyfish', action: 'Sting' },
    lionfish: { name: 'Lionfish', action: 'Bite' },
    octopus: { name: 'Octopus', action: 'Bite' },
    pufferfish: { name: 'Pufferfish', action: 'Bite' },
    stingray: { name: 'Stingray', action: 'Sting' }
  };

  function speciesWording(key) {
    return SPECIES_BITE_WORDING[key] || SPECIES_BITE_WORDING.shark;
  }

  function speciesBucket(alpha) {
    var length = String(alpha || '').length;
    if (length <= 4) { return SPECIES_BUCKETS.short; }
    if (length === 8) { return SPECIES_BUCKETS.eight; }
    return SPECIES_BUCKETS.long;
  }

  function rotationIndex(seed, length) {
    if (!length || length < 1) { return 0; }
    var n = Math.floor(Number(seed));
    if (!isFinite(n) || n < 0) { n = 0; }
    if (n > 0) { n -= 1; }
    return n % length;
  }

  function emptySnapshot() {
    return {
      status: 'ready',
      health: 100,
      maxHealth: 100,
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

  function clamp01(value) {
    if (value < 0) { return 0; }
    if (value > 1) { return 1; }
    return value;
  }

  function easeOut(value) {
    var t = clamp01(value);
    return 1 - (1 - t) * (1 - t);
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
    ensureDependencies();
    options = options || {};
    this.canvas = canvas || null;
    this.container = options.container || (canvas && canvas.parentNode) || null;
    this.ctx = (this.canvas && typeof this.canvas.getContext === 'function')
      ? this.canvas.getContext('2d') : null;
    this.snapshotProvider = (typeof options.getSnapshot === 'function')
      ? options.getSnapshot : null;
    this.onFrame = (typeof options.onFrame === 'function') ? options.onFrame : null;
    this.onResize = (typeof options.onResize === 'function') ? options.onResize : null;
    this.assetManifest = options.assetManifest || Manifest;
    this.ImageCtor = options.Image ||
      ((typeof Image === 'function') ? Image : null);
    this._assetsEnabled = options.loadAssets !== false;
    this.images = {};
    this.assetState = {};
    this.effects = [];
    this._sharkPositions = {};
    this._sharkHits = {};
    this._sharkSpecies = {};
    this._currentTime = null;
    this.previewSnapshot = null;
    this.layout = Layout.computeLayout({ width: 0, height: 0, dpr: 1 });
    this.running = false;
    this.destroyed = false;
    this.rafId = null;
    this.lastNow = null;
    this._resizeObserver = null;
    this._raf = getRequestAnimationFrame(options);
    this._caf = getCancelAnimationFrame(options);
    this._ResizeObserver = getResizeObserver(options);
    this._boundTick = this._tick.bind(this);
    this._boundWindowResize = this.resize.bind(this);

    this._loadAssets();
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

    _loadAssets: function () {
      if (!this._assetsEnabled || !this.ImageCtor || !this.assetManifest) { return; }
      var self = this;
      Object.keys(this.assetManifest).forEach(function (key) {
        var entry = self.assetManifest[key];
        if (!entry || !entry.src || entry.enabled === false) {
          self.assetState[key] = 'fallback';
          return;
        }
        self.assetState[key] = 'loading';
        try {
          var img = new self.ImageCtor();
          img.onload = function () {
            self.images[key] = img;
            self.assetState[key] = 'loaded';
          };
          img.onerror = function () {
            delete self.images[key];
            self.assetState[key] = 'fallback';
          };
          img.src = entry.src;
        }
        catch (e) {
          delete self.images[key];
          self.assetState[key] = 'fallback';
        }
      });
    },

    _now: function () {
      if (isFiniteNumber(this._currentTime)) { return this._currentTime; }
      if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
      }
      return Date.now();
    },

    handleEvents: function (events, now) {
      if (!Array.isArray(events)) { return; }
      var t = isFiniteNumber(now) ? now : this._now();
      for (var i = 0; i < events.length; i++) {
        this.handleEvent(events[i], t);
      }
    },

    handleEvent: function (event, now) {
      if (!event || this.destroyed) { return; }
      var t = isFiniteNumber(now) ? now : this._now();
      if (event.type === 'word-accepted') {
        this._addProjectileEffect(event, t);
      }
      else if (event.type === 'shark-solved') {
        this._addSolveEffect(event, t);
      }
      else if (event.type === 'shark-missed') {
        this._addMissEffect(event, t);
      }
    },

    _tierForEvent: function (event) {
      if (event && typeof event.remaining !== 'undefined') {
        var remaining = Array.isArray(event.remaining)
          ? event.remaining.length : Number(event.remaining);
        if (isFinite(remaining)) {
          return Layout.solutionTier(Math.max(1, remaining));
        }
      }
      var total = Number(event && event.totalSolutions);
      if (!isFinite(total) || total < 1) {
        total = (event && Array.isArray(event.answers)) ? event.answers.length : 1;
      }
      return Layout.solutionTier(Math.max(1, total));
    },

    _styleForEvent: function (event) {
      var tier = this._tierForEvent(event);
      return TIER_STYLES[tier.color] || TIER_STYLES.palegreen;
    },

    _positionForEvent: function (event, laneFallback) {
      var id = event ? event.sharkId : null;
      if (id !== null && typeof id !== 'undefined' && this._sharkPositions[id]) {
        return this._sharkPositions[id];
      }
      var snapshot = this.getSnapshot();
      var sharks = (snapshot && Array.isArray(snapshot.sharks)) ? snapshot.sharks : [];
      for (var i = 0; i < sharks.length; i++) {
        if (sharks[i].id === id) {
          var placed = Layout.sharkLayout(this.layout, sharks[i], 120);
          var style = this._styleForEvent(event);
          return { x: placed.x, y: placed.y, lane: placed.lane,
                   color: style.fill, light: style.light,
                   tierColor: this._tierForEvent(event).color };
        }
      }
      var lane = Layout.laneGeometry(this.layout,
        (typeof laneFallback === 'number') ? laneFallback : 0);
      var fallbackStyle = this._styleForEvent(event);
      return {
        x: Layout.LOGICAL_WIDTH - 180,
        y: lane.centerY,
        lane: lane.index,
        color: fallbackStyle.fill,
        light: fallbackStyle.light,
        tierColor: this._tierForEvent(event).color
      };
    },

    _addProjectileEffect: function (event, now) {
      var pos = this._positionForEvent(event);
      var style = this._styleForEvent(event);
      if (event && event.sharkId !== null && typeof event.sharkId !== 'undefined') {
        this._sharkHits[event.sharkId] = now;
      }
      this.effects.push({
        type: 'projectile', start: now, duration: 220,
        fromX: Layout.LOGICAL_WIDTH - 82, fromY: Layout.LOGICAL_HEIGHT / 2,
        toX: pos.x, toY: pos.y, color: style.fill
      });
      this.effects.push({
        type: 'burst', start: now + 170, duration: 260,
        x: pos.x, y: pos.y, color: style.fill, light: style.light,
        count: 8, seed: Number(event.sharkId) || 1, kind: 'hit'
      });
    },

    _addSolveEffect: function (event, now) {
      var pos = this._positionForEvent(event);
      var style = this._styleForEvent(event);
      this.effects.push({
        type: 'shark-defeat', start: now, duration: 480,
        x: pos.x, y: pos.y, seed: Number(event.sharkId) || 1,
        style: style,
        species: this._speciesForEvent(event),
        tierColor: pos.tierColor || this._tierForEvent(event).color
      });
      this.effects.push({
        type: 'burst', start: now, duration: 480,
        x: pos.x, y: pos.y, color: style.fill, light: style.light,
        count: 18, seed: Number(event.sharkId) || 1, kind: 'solve'
      });
    },

    _addMissEffect: function (event, now) {
      var pos = this._positionForEvent(event);
      var style = this._styleForEvent(event);
      var species = this._speciesForEvent(event) || 'shark';
      if (event) { event.species = species; }
      this.effects.push({
        type: 'miss', start: now, duration: 520,
        x: pos.x, y: pos.y
      });
      // The shark lunges from its last position and briefly covers the
      // submersible as it swallows it (then reveals the next life's vessel).
      this.effects.push({
        type: 'swallow', start: now, duration: 950,
        fromX: pos.x, fromY: pos.y,
        // Leave enough room for the scaled shark's snout and open mouth to
        // stay inside the right edge of the arena while it covers the vessel.
        toX: Layout.LOGICAL_WIDTH - 200,
        toY: Layout.LOGICAL_HEIGHT / 2,
        style: style,
        species: species,
        tierColor: pos.tierColor || this._tierForEvent(event).color,
        seed: Number(event.sharkId) || 1
      });
      this.effects.push({
        type: 'burst', start: now, duration: 380,
        x: Layout.LOGICAL_WIDTH - 68, y: Layout.LOGICAL_HEIGHT / 2,
        color: '#dc143c', light: '#ffd0d0', count: 10,
        seed: Number(event.sharkId) || 1, kind: 'miss'
      });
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
      if (this.onResize) { this.onResize(this.layout); }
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
      this.onResize = null;
      this._lastSnapshot = null;
      this.effects = [];
      this._sharkPositions = {};
      this._sharkHits = {};
      this._sharkSpecies = {};
      this.images = {};
      this._currentTime = null;
    },

    _tick: function (now) {
      if (!this.running) { return; }
      var dt = 0;
      if (this.lastNow !== null) {
        dt = Math.max(0, Math.min(100, now - this.lastNow));
      }
      this.lastNow = now;
      this._currentTime = now;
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
      if (!isFiniteNumber(now)) { now = this._now(); }
      this._currentTime = now;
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
      this._drawEffects(ctx, now);
      this._drawHud(ctx, snapshot, layout);
      this._drawOverlays(ctx, snapshot, layout);
      ctx.restore();
    },

    _drawBackground: function (ctx, now) {
      var width = Layout.LOGICAL_WIDTH;
      var height = Layout.LOGICAL_HEIGHT;
      if (this.images.background) {
        ctx.drawImage(this.images.background, 0, 0, width, height);
        return;
      }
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

      if (this.images.vessel && this.assetManifest && this.assetManifest.vessel) {
        var entry = this.assetManifest.vessel;
        var anchor = entry.anchor || { x: x, y: centerY };
        this._drawSpriteFrame(ctx, this.images.vessel, entry, 0,
                              anchor.x, anchor.y + bob);
        return;
      }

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

    _drawSpriteFrame: function (ctx, image, entry, frameIndex, x, y, scale, alpha) {
      if (!ctx || !image || !entry || !ctx.drawImage) { return false; }
      var frames = entry.frames || {};
      var width = Number(frames.width);
      var height = Number(frames.height);
      if (!isFinite(width) || width <= 0 || !isFinite(height) || height <= 0) {
        return false;
      }
      var cols = Math.max(1, Number(frames.cols) || 1);
      var frame = Math.max(0, Math.floor(Number(frameIndex) || 0));
      var sx = (frame % cols) * width;
      var sy = Math.floor(frame / cols) * height;
      var pivot = entry.pivot || { x: 0.5, y: 0.5 };
      var px = isFinite(Number(pivot.x)) ? Number(pivot.x) : 0.5;
      var py = isFinite(Number(pivot.y)) ? Number(pivot.y) : 0.5;
      var s = (isFinite(Number(scale)) && Number(scale) > 0) ? Number(scale) : 1;
      var a = isFinite(Number(alpha)) ? clamp01(Number(alpha)) : 1;
      ctx.save();
      if (a !== 1) { ctx.globalAlpha = ctx.globalAlpha * a; }
      ctx.translate(x, y);
      if (s !== 1) { ctx.scale(s, s); }
      ctx.drawImage(image, sx, sy, width, height,
                    -width * px, -height * py, width, height);
      ctx.restore();
      return true;
    },

    _sharkFrameForTier: function (frames, frameInTier, tierColor) {
      var tierOrder = (frames && Array.isArray(frames.tierOrder))
        ? frames.tierOrder : null;
      if (!tierOrder || !tierOrder.length) { return frameInTier; }
      var tierIndex = tierOrder.indexOf(tierColor);
      if (tierIndex < 0) { tierIndex = 0; }
      var cols = Math.max(1, Number(frames.cols) || 1);
      var tierRows = Number(frames.tierRows);
      if (!isFinite(tierRows) || tierRows < 1) {
        tierRows = Math.max(1, Math.floor((Number(frames.rows) || 1) / tierOrder.length));
      }
      return tierIndex * tierRows * cols + frameInTier;
    },

    _speciesEntry: function (key) {
      var manifest = this.assetManifest || {};
      var entry = key ? manifest[key] : null;
      if (!entry || !entry.src || entry.enabled === false) { return null; }
      return entry;
    },

    _speciesKeys: function () {
      var manifest = this.assetManifest || {};
      var keys = [];
      Object.keys(manifest).forEach(function (key) {
        var entry = manifest[key];
        if (!entry || !entry.src || entry.enabled === false) { return; }
        if (entry.species === true) { keys.push(key); }
      });
      if (keys.indexOf('shark') === -1) {
        var legacy = manifest.shark;
        if (legacy && legacy.src && legacy.enabled !== false) {
          keys.push('shark');
        }
      }
      return keys;
    },

    _loadedSpeciesKeys: function () {
      var self = this;
      return this._speciesKeys().filter(function (key) {
        return !!self.images[key];
      });
    },

    _resolveSpeciesKey: function (alpha, seed) {
      var bucket = speciesBucket(alpha);
      var available = this._loadedSpeciesKeys();
      if (!available.length) { return null; }
      var preferredIndex = rotationIndex(seed, bucket.length);
      for (var i = 0; i < bucket.length; i++) {
        var candidate = bucket[(preferredIndex + i) % bucket.length];
        if (available.indexOf(candidate) !== -1) { return candidate; }
      }
      if (available.indexOf('shark') !== -1) { return 'shark'; }
      return available[0];
    },

    _speciesForShark: function (shark) {
      var alpha = shark && (shark.alpha || shark.displayAlpha);
      return this._resolveSpeciesKey(alpha, shark && shark.id);
    },

    _speciesForEvent: function (event) {
      var id = event ? event.sharkId : null;
      var alpha = event && (event.alpha || event.displayAlpha);
      if (!alpha) {
        if (id !== null && typeof id !== 'undefined' && this._sharkSpecies[id]) {
          return this._sharkSpecies[id];
        }
        var available = this._loadedSpeciesKeys();
        if (!available.length) { return null; }
        return available.indexOf('shark') !== -1 ? 'shark' : available[0];
      }
      return this._resolveSpeciesKey(alpha, id);
    },

    speciesName: function (key) {
      return speciesWording(key).name;
    },

    speciesBiteLabel: function (key) {
      var wording = speciesWording(key);
      return wording.name + ' ' + wording.action + '!';
    },

    _drawSharkPose: function (ctx, x, y, frameInTier, tierColor, scale, alpha,
                              speciesKey) {
      var key = speciesKey || 'shark';
      var entry = this._speciesEntry(key);
      if (!entry || !this.images[key]) {
        if (key !== 'shark' && this._speciesEntry('shark') && this.images.shark) {
          key = 'shark';
          entry = this._speciesEntry('shark');
        }
        else {
          return false;
        }
      }
      var frames = entry.frames || { cols: 1, rows: 1, width: 240, height: 120 };
      var frame = this._sharkFrameForTier(frames, frameInTier, tierColor);
      return this._drawSpriteFrame(ctx, this.images[key], entry, frame,
                                   x, y, scale, alpha);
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
        var tier = Layout.solutionTier(remainingCount);
        var style = TIER_STYLES[tier.color] || TIER_STYLES.palegreen;
        var fontLogical = layout.labelFontLogical;
        var countFontLogical = fontLogical * 0.8;
        var gap = fontLogical * 0.45;
        var badgePad = countFontLogical * 0.35;
        var countText = remainingCount + '/' + total;
        var labelAlpha = shark.displayAlpha || shark.alpha;

        ctx.save();
        ctx.font = labelFont(fontLogical);
        var alphaWidth = ctx.measureText(labelAlpha).width;
        ctx.font = labelFont(countFontLogical);
        var countWidth = ctx.measureText(countText).width;
        var contentWidth = alphaWidth + gap + countWidth + badgePad * 2;
        var labelWidth = Layout.labelWidthForText(contentWidth);
        var placed = Layout.sharkLayout(layout, shark, labelWidth);
        var speciesKey = this._speciesForShark(shark);
        this._sharkSpecies[shark.id] = speciesKey;
        this._sharkPositions[shark.id] = {
          x: placed.x, y: placed.y, lane: placed.lane,
          color: style.fill, light: style.light, tierColor: tier.color,
          species: speciesKey
        };

        var hitAt = this._sharkHits[shark.id];
        var hitPose = null;
        if (isFiniteNumber(hitAt)) {
          if (now >= hitAt && now - hitAt <= 140) { hitPose = 'hit'; }
          if (now - hitAt > 200) { delete this._sharkHits[shark.id]; }
        }

        var drewSprite = speciesKey &&
          this._drawSharkSprite(ctx, placed, now, shark.id || i, tier.color,
                                hitPose, speciesKey);
        if (!drewSprite) {
          this._drawSharkBody(ctx, placed.x, placed.y, style, now, shark.id || i);
        }
        this._drawSharkLabel(ctx, placed, labelAlpha, countText, style,
                             alphaWidth, countWidth, gap, badgePad, fontLogical,
                             countFontLogical);
        ctx.restore();
      }
    },

    _drawSharkSprite: function (ctx, placed, now, phaseSeed, tierColor, pose,
                                speciesKey) {
      var key = speciesKey || 'shark';
      var entry = this._speciesEntry(key);
      if (!entry || !this.images[key]) { return false; }
      var frames = entry.frames || { cols: 1, rows: 1, width: 240, height: 120, swim: [0] };
      var poseKey = pose || 'swim';
      var poseFrames = (frames[poseKey] && frames[poseKey].length)
        ? frames[poseKey] : ((frames.swim && frames.swim.length) ? frames.swim : [0]);
      var frameInTier;
      if (pose) {
        frameInTier = poseFrames[0] || 0;
      }
      else {
        var phase = Math.floor((now / 440) + (Number(phaseSeed) || 0)) % poseFrames.length;
        frameInTier = poseFrames[phase] || 0;
      }
      return this._drawSharkPose(ctx, placed.x, placed.y, frameInTier, tierColor,
                                 1, 1, key);
    },

    _drawSharkBody: function (ctx, x, y, style, now, phaseSeed, scale, mouthOpen) {
      var sway = Math.sin(now / 180 + (Number(phaseSeed) || 0)) * 5;

      ctx.save();
      ctx.translate(x, y);
      if (scale && scale !== 1) { ctx.scale(scale, scale); }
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
      var open = (typeof mouthOpen === 'number') ? clamp01(mouthOpen) : 0;
      if (open > 0.02) {
        // Open jaw with a dark interior and two rows of triangular teeth.
        ctx.save();
        ctx.fillStyle = '#1a0a10';
        ctx.beginPath();
        ctx.moveTo(104, 1);
        ctx.quadraticCurveTo(86, -2 - 4 * open, 60, -6 - 12 * open);
        ctx.quadraticCurveTo(56, 4, 62, 8 + 18 * open);
        ctx.quadraticCurveTo(84, 8 + 6 * open, 104, 3);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#061720';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.fillStyle = '#f4fbff';
        for (var t = 0; t < 4; t++) {
          var ux = 96 - t * 10;
          var uy = -1 - open * (3 + t * 2.5);
          var tip = uy + 6 + open * 4;
          ctx.beginPath();
          ctx.moveTo(ux + 4, uy);
          ctx.lineTo(ux, uy + 0.8);
          ctx.lineTo(ux + 1.8, tip);
          ctx.closePath();
          ctx.fill();
        }
        for (var b = 0; b < 3; b++) {
          var lx = 92 - b * 10;
          var ly = 5 + open * (4 + b * 3);
          var ltip = ly - 6 - open * 3;
          ctx.beginPath();
          ctx.moveTo(lx + 4, ly);
          ctx.lineTo(lx, ly - 0.5);
          ctx.lineTo(lx + 1.8, ltip);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
      else {
        ctx.beginPath();
        ctx.moveTo(100, 3);
        ctx.quadraticCurveTo(88, 12, 78, 8);
        ctx.stroke();
      }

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

    _drawEffects: function (ctx, now) {
      if (!this.effects.length) { return; }
      var remaining = [];
      for (var i = 0; i < this.effects.length; i++) {
        var effect = this.effects[i];
        var end = effect.start + effect.duration;
        if (now > end) { continue; }
        remaining.push(effect);
        if (now < effect.start) { continue; }
        var p = clamp01((now - effect.start) / effect.duration);

        if (effect.type === 'projectile') {
          var px = effect.fromX + (effect.toX - effect.fromX) * p;
          var py = effect.fromY + (effect.toY - effect.fromY) * p;
          ctx.save();
          ctx.lineCap = 'round';
          ctx.globalAlpha = 0.8;
          ctx.strokeStyle = effect.color || '#bff4ff';
          ctx.lineWidth = 8;
          ctx.beginPath();
          ctx.moveTo(effect.fromX, effect.fromY);
          ctx.lineTo(px, py);
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(effect.fromX, effect.fromY);
          ctx.lineTo(px, py);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(px, py, 6, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.restore();
        }
        else if (effect.type === 'burst') {
          var eased = easeOut(p);
          var count = effect.count || 10;
          var baseAngle = ((Number(effect.seed) || 1) % 17) * 0.37;
          ctx.save();
          ctx.globalAlpha = 1 - p;
          ctx.strokeStyle = effect.color || '#bff4ff';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(effect.x, effect.y, 10 + 52 * eased, 0, Math.PI * 2);
          ctx.stroke();
          for (var j = 0; j < count; j++) {
            var angle = baseAngle + (j * Math.PI * 2 / count);
            var distance = 12 + (52 + (j % 3) * 10) * eased;
            var bx = effect.x + Math.cos(angle) * distance;
            var by = effect.y + Math.sin(angle) * distance;
            ctx.beginPath();
            ctx.arc(bx, by, 4 + (j % 2) * 2, 0, Math.PI * 2);
            ctx.fillStyle = (j % 2) ? (effect.light || '#ffffff')
                                   : (effect.color || '#bff4ff');
            ctx.fill();
          }
          ctx.restore();
        }
        else if (effect.type === 'shark-defeat') {
          var dp = clamp01((now - effect.start) / effect.duration);
          var defeatSpecies = effect.species || 'shark';
          var defeatEntry = this._speciesEntry(defeatSpecies) ||
                            (this.assetManifest && this.assetManifest.shark);
          var defeatFrames = (defeatEntry && defeatEntry.frames) ||
                             { hit: [3], defeat: [4, 5] };
          var defeatFrame;
          if (dp < 0.25) {
            defeatFrame = (defeatFrames.hit && defeatFrames.hit.length)
              ? defeatFrames.hit[0] : 0;
          }
          else if (dp < 0.62) {
            defeatFrame = (defeatFrames.defeat && defeatFrames.defeat.length)
              ? defeatFrames.defeat[0] : 0;
          }
          else {
            defeatFrame = (defeatFrames.defeat && defeatFrames.defeat.length > 1)
              ? defeatFrames.defeat[defeatFrames.defeat.length - 1]
              : ((defeatFrames.defeat && defeatFrames.defeat[0]) || 0);
          }
          var dAlpha = dp > 0.62 ? 1 - ((dp - 0.62) / 0.38) : 1;
          var dScale = 1 + 0.08 * easeOut(Math.min(1, dp / 0.3));
          var drewDefeat = this._drawSharkPose(ctx, effect.x, effect.y,
                              defeatFrame, effect.tierColor, dScale, dAlpha,
                              defeatSpecies);
          if (!drewDefeat) {
            var defeatStyle = effect.style ||
              TIER_STYLES[effect.tierColor] || TIER_STYLES.palegreen;
            ctx.save();
            ctx.globalAlpha = dAlpha;
            this._drawSharkBody(ctx, effect.x, effect.y, defeatStyle, now,
                                effect.seed, dScale, 1);
            ctx.restore();
          }
        }
        else if (effect.type === 'swallow') {
          var sp = clamp01((now - effect.start) / effect.duration);
          var sx, sy, scale, alpha, mouth;
          if (sp < 0.38) {
            var lunge = easeOut(sp / 0.38);
            var glide = lunge * lunge * (3 - 2 * lunge);
            sx = effect.fromX + (effect.toX - effect.fromX) * lunge;
            sy = effect.fromY + (effect.toY - effect.fromY) * glide;
            scale = 1 + 0.55 * lunge;
            alpha = 1;
            mouth = lunge;
          }
          else if (sp < 0.78) {
            sx = effect.toX;
            sy = effect.toY;
            var hold = (sp - 0.38) / 0.40;
            scale = 1.55 + Math.sin(hold * Math.PI) * 0.12;
            alpha = 1;
            mouth = 0.9 + Math.sin(hold * Math.PI) * 0.1;
          }
          else {
            var leave = (sp - 0.78) / 0.22;
            sx = effect.toX + 18 * leave;
            sy = effect.toY - 12 * leave;
            scale = 1.67 - 0.9 * leave;
            alpha = 1 - leave;
            mouth = Math.max(0, 1 - leave * 1.5);
          }
          var swallowSpecies = effect.species || 'shark';
          var swallowEntry = this._speciesEntry(swallowSpecies) ||
                             (this.assetManifest && this.assetManifest.shark);
          var swallowFrames = (swallowEntry && swallowEntry.frames) || {};
          var swallowFrame = (swallowFrames.swallow && swallowFrames.swallow.length)
            ? swallowFrames.swallow[0]
            : ((swallowFrames.hit && swallowFrames.hit.length) ? swallowFrames.hit[0] : 0);
          if (!this._drawSharkPose(ctx, sx, sy, swallowFrame,
                                   effect.tierColor, scale, alpha,
                                   swallowSpecies)) {
            ctx.save();
            ctx.globalAlpha = alpha;
            this._drawSharkBody(ctx, sx, sy, effect.style, now, effect.seed, scale, mouth);
            ctx.restore();
          }
        }
        else if (effect.type === 'miss') {
          var alpha = 1 - p;
          ctx.save();
          ctx.fillStyle = 'rgba(220, 20, 60, ' + (alpha * 0.18) + ')';
          ctx.fillRect(0, 0, Layout.LOGICAL_WIDTH, Layout.LOGICAL_HEIGHT);
          ctx.strokeStyle = 'rgba(255, 143, 163, ' + alpha + ')';
          ctx.lineWidth = 10;
          ctx.beginPath();
          ctx.rect(0, 0, Layout.LOGICAL_WIDTH, Layout.LOGICAL_HEIGHT);
          ctx.stroke();
          ctx.restore();
        }
      }
      this.effects = remaining;
    },

    _drawOverlays: function (ctx, snapshot, layout) {
      var status = snapshot && snapshot.status;
      if (status !== 'paused' && status !== 'game-over' && status !== 'ended' &&
          status !== 'quiz-complete' && status !== 'victory') {
        return;
      }
      var title = '';
      var lines = [];
      var score = (snapshot && isFiniteNumber(Number(snapshot.score)))
        ? Number(snapshot.score) : 0;
      if (status === 'paused') {
        title = 'PAUSED';
        lines = ['Click Resume to continue.'];
      }
      else if (status === 'game-over') {
        title = 'GAME OVER';
        lines = ['Score: ' + score, 'Press Enter to play again'];
      }
      else if (status === 'quiz-complete') {
        title = 'QUIZ COMPLETE';
        lines = ['Score: ' + score, 'Press Enter to play again'];
      }
      else if (status === 'victory') {
        title = 'VICTORY!';
        var cleared = (snapshot && Number(snapshot.maxWaves) > 0)
          ? Number(snapshot.maxWaves) : 25;
        lines = ['Score: ' + score, cleared + ' waves cleared!', 'Press Enter to play again'];
      }
      else {
        title = 'GAME ENDED';
        lines = ['Score: ' + score, 'Press Enter to play again'];
      }

      var width = Layout.LOGICAL_WIDTH;
      var height = Layout.LOGICAL_HEIGHT;
      var panelWidth = 560;
      var panelHeight = lines.length <= 1 ? 190 : (lines.length === 2 ? 220 : 260);
      var panelX = (width - panelWidth) / 2;
      var panelY = (height - panelHeight) / 2;

      ctx.save();
      ctx.fillStyle = 'rgba(2, 10, 16, 0.62)';
      ctx.fillRect(0, 0, width, height);
      roundedRectPath(ctx, panelX, panelY, panelWidth, panelHeight, 18);
      ctx.fillStyle = 'rgba(3, 18, 27, 0.94)';
      ctx.fill();
      ctx.strokeStyle = '#bff4ff';
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = labelFont(layout.labelFontLogical * 1.7);
      ctx.fillStyle = '#f4fbff';
      ctx.fillText(title, width / 2, panelY + 68);
      ctx.font = hudFont(layout.labelFontLogical * 0.95);
      ctx.fillStyle = '#cfeaf4';
      for (var i = 0; i < lines.length; i++) {
        ctx.fillText(lines[i], width / 2, panelY + 128 + i * (layout.labelFontLogical * 1.5));
      }
      ctx.restore();
    },

    _drawHud: function (ctx, snapshot, layout) {
      var hasHealth = snapshot && typeof snapshot.health !== 'undefined' &&
        snapshot.health !== null && isFiniteNumber(Number(snapshot.health));
      var health = hasHealth ? Number(snapshot.health) : 0;
      var maxHealth = (snapshot && typeof snapshot.maxHealth !== 'undefined' &&
        snapshot.maxHealth !== null && isFiniteNumber(Number(snapshot.maxHealth)) &&
        Number(snapshot.maxHealth) > 0) ? Number(snapshot.maxHealth) : 100;
      if (health < 0) { health = 0; }
      if (health > maxHealth) { health = maxHealth; }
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

      var barX = 18;
      var barWidth = 280;
      var barHeight = 22;
      var barY = (hudHeight - barHeight) / 2;
      ctx.fillStyle = 'rgba(190, 244, 255, 0.18)';
      ctx.fillRect(barX, barY, barWidth, barHeight);
      if (hasHealth && health > 0) {
        var ratio = health / maxHealth;
        ctx.fillStyle = ratio > 0.5 ? '#7ee787'
          : (ratio > 0.25 ? '#ffd166' : '#ff7b72');
        ctx.fillRect(barX, barY, barWidth * ratio, barHeight);
      }
      ctx.strokeStyle = '#bff4ff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.rect(barX, barY, barWidth, barHeight);
      ctx.stroke();
      ctx.fillStyle = '#f4fbff';
      ctx.fillText(hasHealth ? ('HEALTH ' + Math.round(health)) : 'HEALTH --',
                   barX + barWidth + 18, y);
      ctx.fillText('SCORE ' + score, 580, y);
      ctx.fillText('STREAK ' + streak, 860, y);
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
