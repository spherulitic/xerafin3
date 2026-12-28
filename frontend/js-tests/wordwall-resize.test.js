// Wall of Words floating resize and large grid (issue #867).
const fs = require('node:fs');
const path = require('node:path');
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');

const HTML = path.join(__dirname, '..', 'html');
const JS = path.join(HTML, 'js');
const JQUERY = path.join(HTML, 'vendor', 'jQuery', 'jquery-3.3.1.min.js');

const dom = new JSDOM(
  '<!doctype html><html><body>' +
    '<div id="pan_1_g">' +
      '<div id="header_pan_1_g"></div>' +
      '<div id="content_pan_1_g">' +
        '<div id="wordwallWrapper">' +
          '<div id="wordwallCanvasWrapper">' +
            '<canvas id="wordwallCanvas"></canvas>' +
            '<canvas id="bgCanvas"></canvas>' +
          '</div>' +
          '<div id="answerArea"></div>' +
        '</div>' +
      '</div>' +
    '</div>' +
  '</body></html>',
  { url: 'http://localhost/', runScripts: 'outside-only' }
);
const w = dom.window;
after(function () { w.close(); });

function load(code, label) {
  try {
    w.eval(code);
  } catch (e) {
    throw new Error(`failed to load ${label}: ${e.message}`, { cause: e });
  }
}

load(fs.readFileSync(JQUERY, 'utf8'), 'jQuery');
load('window.$ = window.jQuery = jQuery;', 'jQuery alias');
load(fs.readFileSync(path.join(JS, 'core.xerafin.js'), 'utf8'), 'core.xerafin.js');
load('isMobile = function () { return false; };', 'isMobile stub');
load(fs.readFileSync(path.join(JS, 'frag.answerArea.js'), 'utf8') +
     '\nwindow.AnswerArea = AnswerArea;', 'frag.answerArea.js');
load(fs.readFileSync(path.join(JS, 'wordwall.js'), 'utf8') +
     '\nwindow.Wordwall = Wordwall;', 'wordwall.js');

// The resize path only paints the background; a no-op context is enough.
// measureText returns a fixed width so menu layout can be checked, and
// fillText records positions so text alignment can be asserted.
var fillTextCalls = [];
w.HTMLCanvasElement.prototype.getContext = function () {
  return {
    clearRect: function () {},
    fillRect: function () {},
    fillText: function (text, x, y) { fillTextCalls.push({ text: text, x: x, y: y }); },
    measureText: function () { return { width: 80 }; },
    createPattern: function () { return {}; }
  };
};

function el(id) {
  return w.document.getElementById(id);
}

function metric(id, prop, value) {
  Object.defineProperty(el(id), prop, {
    configurable: true,
    get: function () { return value; }
  });
}

function setFloating(floating) {
  w.xerafin.floatPanel.isFloating = function () { return floating; };
}

beforeEach(function () {
  w.localStorage.clear();
  w.localStorage.gWordwallTheme = '1'; // honeydew background, no Image
  fillTextCalls.length = 0;
  w.xerafin = {
    config: w.eval('new Config()'),
    floatPanel: {
      isFloating: function () { return false; },
      setEnabled: function () {},
      setLocked: function () {}
    }
  };
  metric('pan_1_g', 'clientHeight', 700);
  metric('header_pan_1_g', 'offsetHeight', 40);
  metric('content_pan_1_g', 'clientWidth', 900);
  metric('content_pan_1_g', 'offsetWidth', 900);
  metric('wordwallWrapper', 'offsetHeight', 400);
  metric('wordwallCanvasWrapper', 'offsetHeight', 200);
  el('wordwallCanvas').width = 0;
  el('wordwallCanvas').height = 0;
  el('bgCanvas').width = 0;
  el('bgCanvas').height = 0;
});

test('docked games keep the 3x8 grid and the 360px cap', function () {
  metric('content_pan_1_g', 'clientWidth', 340);
  var ww = new w.Wordwall();
  setFloating(false);

  ww.resize();

  assert.strictEqual(ww.INVW, 320);
  assert.strictEqual(ww.INVH, 320);
  assert.strictEqual(el('wordwallCanvas').width, 320);
  assert.strictEqual(el('wordwallCanvas').height, 320);
  assert.strictEqual(el('bgCanvas').width, 320);
  assert.strictEqual(el('bgCanvas').height, 320);
  assert.strictEqual(ww.grid.width, 3);
  assert.strictEqual(ww.grid.height, 8);
  assert.strictEqual(ww.QUIZ_SIZE, 24);
});

test('floating games fill the panel width and height', function () {
  var ww = new w.Wordwall();
  setFloating(true);

  ww.resize();

  // 900 - 20 = 880 wide; 700 - 40 header - 200 answer area - 8 = 452 high.
  // The canvas is deliberately not square: it uses the panel's full width.
  assert.strictEqual(ww.INVW, 880);
  assert.strictEqual(ww.INVH, 452);
  assert.strictEqual(el('wordwallCanvas').width, 880);
  assert.strictEqual(el('wordwallCanvas').height, 452);
  assert.strictEqual(el('bgCanvas').width, 880);
  assert.strictEqual(el('bgCanvas').height, 452);
  // 880 * 0.95 / 80 = 10 columns, capped at 8.
  assert.strictEqual(ww.grid.width, 8);
  assert.strictEqual(ww.grid.height, 8);
  assert.strictEqual(ww.QUIZ_SIZE, 64);
});

test('grid columns grow with the square and cap at 8', function () {
  var ww = Object.create(w.Wordwall.prototype);

  var cases = [
    [250, 3], [360, 4], [430, 5], [510, 6], [595, 7], [680, 8], [1200, 8]
  ];
  cases.forEach(function (c) {
    ww.INVW = c[0];
    var dims = ww.gridDimensions(true);
    assert.strictEqual(dims.width, c[1], 'canvas ' + c[0]);
    assert.strictEqual(dims.height, 8, 'canvas ' + c[0]);
  });

  ww.INVW = 1200;
  var docked = ww.gridDimensions(false);
  assert.strictEqual(docked.width, 3);
  assert.strictEqual(docked.height, 8);
});

test('menu options are centred on the canvas', function () {
  var ww = new w.Wordwall();
  setFloating(true);
  ww.resize();

  ww.menu.init();
  assert.strictEqual(ww.menu.rightMenuRight, ww.INVW / 2);

  ww.menu.display(0);
  assert.strictEqual(ww.menu.rightMenuWidth, 80);
  assert.strictEqual(ww.menu.rightMenuRight, ww.INVW / 2 + 40);
});

test('game over stats line up with the Game Over heading', function () {
  var ww = new w.Wordwall();
  setFloating(true);
  ww.resize();
  ww.score.total = 10;
  ww.score.correct = 5;
  ww.score.incorrect = 2;
  fillTextCalls.length = 0;

  ww.gameover.display(0);

  var line = fillTextCalls.filter(function (c) { return c.text === 'Correct: 5'; })[0];
  assert.ok(line, 'expected the Correct stat to be drawn');
  // The stub reports every string as 80px wide, so "Game Over" starts at INVW/2 - 40.
  assert.strictEqual(line.x, ww.INVW / 2 - 40);
});

test('an active game is never resized', function () {
  var ww = new w.Wordwall();
  ww.INVW = ww.INVH = 320;
  ww.gameState = 'active';
  setFloating(true);

  ww.resize();

  assert.strictEqual(ww.INVW, 320);
  assert.strictEqual(ww.INVH, 320);
  assert.strictEqual(el('wordwallCanvas').width, 0);
  assert.strictEqual(ww.QUIZ_SIZE, 24);
});

test('resize recalculates grid box sizes from the column count', function () {
  var ww = new w.Wordwall();
  setFloating(true);
  ww.resize();

  ww.grid.layout();

  assert.strictEqual(ww.grid.width, 8);
  assert.ok(Math.abs(ww.grid.boxWidth - (880 - 2 * (880 / 40)) / 8) < 0.001);
});

test('endgame unlocks the panel and resizes the board', function () {
  var ww = new w.Wordwall();
  var calls = [];
  w.xerafin.floatPanel.setEnabled = function (suffix, enabled, keepFloating) {
    calls.push(['enabled', suffix, enabled, keepFloating]);
  };
  w.xerafin.floatPanel.setLocked = function (suffix, locked) {
    calls.push(['locked', suffix, locked]);
  };
  ww.gameState = 'active';
  setFloating(true);

  ww.endgame();

  assert.strictEqual(ww.gameState, 'inactive');
  assert.deepStrictEqual(calls, [['enabled', '1_g', true, true], ['locked', '1_g', false]]);
  assert.strictEqual(ww.INVW, 880);
  assert.strictEqual(ww.INVH, 452);
  assert.strictEqual(ww.QUIZ_SIZE, 64);
});

test('the float button is enabled at the menu and locked during play', function () {
  var ww = new w.Wordwall();
  var calls = [];
  w.xerafin.floatPanel.setEnabled = function (suffix, enabled, keepFloating) {
    calls.push(['enabled', suffix, enabled, keepFloating]);
  };
  w.xerafin.floatPanel.setLocked = function (suffix, locked) {
    calls.push(['locked', suffix, locked]);
  };

  ww.gameState = 'menu';
  ww.updateFloatButton();
  assert.deepStrictEqual(calls, [['enabled', '1_g', true, true], ['locked', '1_g', false]]);

  calls.length = 0;
  ww.gameState = 'active';
  ww.updateFloatButton();
  assert.deepStrictEqual(calls, [['enabled', '1_g', false, true], ['locked', '1_g', true]]);

  calls.length = 0;
  ww.gameState = 'inactive';
  ww.updateFloatButton();
  assert.deepStrictEqual(calls, [['enabled', '1_g', true, true], ['locked', '1_g', false]]);
});
