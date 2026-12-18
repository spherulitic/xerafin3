// Basic Quiz rack sizing and resize handling (issue #885).
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const { createWindow } = require('./support');

const { dom, w } = createWindow();
after(function () { dom.window.close(); });

beforeEach(function () {
  w.document.body.innerHTML = '<div id="QRackParent"></div>';
  w.localStorage.clear();
  delete w.ResizeObserver;
});

test('max-size tile cap is 39px and reserves both tile margins', function () {
  const display = new w.AlphaDisplay({ display: 0 });
  display.newAlpha('ABCDEFGH', 8 * 42, 0);
  assert.strictEqual(display.tileSize, 39);
  assert.strictEqual(display.space, 8 * (39 + 2));
  const tile = display.tiles[0].output();
  assert.strictEqual(tile.style.width, '39px');
  assert.strictEqual(tile.style.marginLeft, '1px');
  assert.strictEqual(tile.style.marginRight, '1px');

  const rack = new w.QRack({ id: 'QRack', pare: 'QRackParent' });
  assert.strictEqual(rack.maxTileSize, 39);
  assert.strictEqual(rack.rack.maxTileSize, 39);
});

test('shrinking hooks does not shrink the tile rack by the hook font size', function () {
  const rack = new w.QRack({ id: 'QRack', pare: 'QRackParent' });
  rack.hookMax = { value: 40 };
  rack.hookMin = { value: 25 };
  rack.findRecursive = function () { return 20; };
  const layout = rack.chooseLayout(400, 336);
  assert.strictEqual(layout.hookWidth, 32);
  assert.strictEqual(layout.hookSize, 20);
  assert.strictEqual(layout.rackSize, 336);
});

test('each rack gets its own container id and sizes against its own container', function () {
  w.document.body.innerHTML = '<div id="quizParent"></div><div id="slothParent"></div>';
  const quizRack = new w.QRack({ id: 'QRack', pare: 'quizParent' });
  const slothRack = new w.QRack({ id: 'SRack', pare: 'slothParent' });
  quizRack.show();
  slothRack.show();

  assert.strictEqual(quizRack.container.id, 'QRackContainer');
  assert.strictEqual(slothRack.container.id, 'SRackContainer');
  assert.strictEqual(w.document.querySelectorAll('#QRackContainer').length, 1);

  const originalWidth = w.$.fn.width;
  w.$.fn.width = function () {
    return this[0] === slothRack.container ? 500 : 0;
  };
  try {
    slothRack.alpha = 'AAIINR';
    slothRack.hookMax = { value: 40 };
    slothRack.hookMin = { value: 25 };
    slothRack.calcWidthsTwo();
    assert.strictEqual(slothRack.availableWidth, 480);
  } finally {
    w.$.fn.width = originalWidth;
  }
});

test('a resize before the first render keeps the current question', async function () {
  w.document.body.innerHTML = '<div id="slothParent"><div id="slothAlpha"></div></div>';
  const alphaParent = w.document.getElementById('slothAlpha');
  let width = 0;
  const originalWidth = w.$.fn.width;
  const originalSortable = w.$.fn.sortable;
  w.$.fn.width = function () {
    if (!this.length) return 0;
    const el = this[0];
    if (el === alphaParent || el.classList.contains('quizAlphaSuper')) return width;
    if (el.classList.contains('quizAlphaLeft')) return 10;
    return 0;
  };
  w.$.fn.sortable = function (arg) { return arg === 'toArray' ? [] : this; };
  try {
    const rack = new w.QRack({ id: 'SRack', pare: 'slothAlpha' });
    rack.show();
    // The rack is hidden when newWord runs, so its first layout is deferred.
    rack.newWord({ alpha: 'AAIINR', solutions: ['AAIINR'], display: 0 });
    assert.strictEqual(rack.rack.alpha, undefined);
    // Showing the game region fires the observer before that deferred layout.
    width = 400;
    rack.resizeFunction();
    await new Promise(function (resolve) { setTimeout(resolve, 150); });
    assert.strictEqual(rack.rack.alpha, 'AAIINR');
    assert.strictEqual(rack.rack.tiles.length, 6);
  } finally {
    w.$.fn.width = originalWidth;
    w.$.fn.sortable = originalSortable;
  }
});

test('a width change in the rack parent triggers a resize', function () {
  let callback = null;
  let observedParent = null;
  w.ResizeObserver = function (cb) {
    callback = cb;
    this.observe = function (el) { observedParent = el; };
    this.disconnect = function () {};
  };
  const parent = w.document.getElementById('QRackParent');
  parent.getBoundingClientRect = function () { return { width: 400 }; };
  const rack = new w.QRack({ id: 'QRack', pare: 'QRackParent' });
  rack.show();
  assert.strictEqual(observedParent, parent);
  rack.alpha = 'ABCDEFGH';
  let resized = 0;
  rack.resizeFunction = function () { resized++; };

  callback([{ contentRect: { width: 400 } }]);
  assert.strictEqual(resized, 0);

  callback([{ contentRect: { width: 385 } }]);
  assert.strictEqual(resized, 1);

  callback([{ contentRect: { width: 0 } }]);
  assert.strictEqual(resized, 1);

  callback([{ contentRect: { width: 385 } }]);
  assert.strictEqual(resized, 2);
});
