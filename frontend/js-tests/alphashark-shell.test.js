// Alphashark game shell, shared answer area, panel cleanup (#937).
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert');
const { createWindow, createPanelsWindow, makeCanvasContext } = require('./support');

const JS = path.join(__dirname, '..', 'html', 'js');
const PANELS = fs.readFileSync(path.join(JS, 'panels.js'), 'utf8');
const LAYOUT = fs.readFileSync(path.join(JS, 'alphasharkLayout.js'), 'utf8');
const ASSETS = fs.readFileSync(path.join(JS, 'alphasharkAssets.js'), 'utf8');
const RENDERER = fs.readFileSync(path.join(JS, 'alphasharkRenderer.js'), 'utf8');
const ALPHASHARK = fs.readFileSync(path.join(JS, 'alphashark.js'), 'utf8');

function makeShellWindow() {
  const { w } = createWindow();
  w.HTMLCanvasElement.prototype.getContext = function () { return makeCanvasContext(); };
  w.requestAnimationFrame = function () { return 1; };
  w.cancelAnimationFrame = function () {};
  w.eval(LAYOUT);
  w.eval(ASSETS);
  w.eval(RENDERER);
  w.eval(PANELS);
  w.xerafin = {
    storage: { data: { overview: { currentQuiz: 42, currentQuizName: 'Default Quiz' } } },
    error: { log: { add: function () {} } }
  };
  w.generatedPanels = [];
  w.generatePanel = function (ident, data, target) {
    w.generatedPanels.push({ ident: ident, data: data, target: target });
    var panel = w.document.createElement('div');
    panel.id = 'pan_' + ident + '_' + data.variant;
    var content = w.document.createElement('div');
    content.id = 'content_pan_' + ident + '_' + data.variant;
    panel.appendChild(content);
    w.document.getElementById('root').appendChild(panel);
  };
  w.eval(ALPHASHARK);
  return w;
}

function ids(w, id) {
  return w.document.querySelectorAll('[id="' + id + '"]').length;
}

test('opening Alphashark creates a floatable 1_h panel with the shared answer area', function () {
  const w = makeShellWindow();
  try {
    w.initAlphashark({ quizid: 17, quizname: 'My Quiz' });

    assert.strictEqual(w.generatedPanels.length, 1);
    assert.strictEqual(w.generatedPanels[0].ident, 1);
    assert.strictEqual(w.generatedPanels[0].data.variant, 'h');
    assert.strictEqual(w.generatedPanels[0].data.floatable, true);
    assert.strictEqual(w.generatedPanels[0].data.title, 'Alphashark');
    assert.strictEqual(w.generatedPanels[0].data.closeButton, false);

    assert.ok(w.alphashark);
    assert.strictEqual(w.alphashark.panelSuffix, '1_h');
    assert.strictEqual(w.alphashark.state, 'ready');
    assert.ok(w.document.getElementById('alphasharkWrapper'));
    assert.ok(w.document.getElementById('alphasharkStage'));
    assert.ok(w.document.getElementById('alphasharkCanvas'));
    assert.strictEqual(w.document.getElementById('alphasharkCanvas').getAttribute('aria-hidden'), 'true');
    assert.ok(w.document.getElementById('alphasharkStartOverlay'));
    assert.ok(w.document.getElementById('alphasharkSizePrompt'));
    assert.strictEqual(w.document.getElementById('alphasharkSizePrompt').hidden, false,
                       'zero-sized jsdom stage should show the expand prompt');
    assert.ok(w.document.getElementById('alphasharkWaveBanner'));
    assert.strictEqual(w.document.getElementById('alphasharkWaveBanner').hidden, true);
    assert.ok(w.document.getElementById('alphasharkMuteButton'));
    assert.strictEqual(w.document.getElementById('alphasharkMuteButton').getAttribute('aria-pressed'),
                       'false');
    assert.ok(w.alphashark.renderer);
    assert.strictEqual(w.alphashark.tooSmall, true);
    assert.strictEqual(w.document.getElementById('alphasharkQuizName').textContent, 'My Quiz');
    assert.strictEqual(w.document.getElementById('alphasharkStartStatus').textContent,
                       'Press Enter to begin.');
    assert.ok(w.document.getElementById('alphasharkStartButton'));

    assert.ok(w.document.getElementById('answerBox'));
    assert.strictEqual(w.document.getElementById('answerBox').disabled, false);
    assert.strictEqual(w.document.getElementById('leftButton').textContent, 'Pause');
    assert.strictEqual(w.document.getElementById('rightButton').textContent, 'End');
    assert.strictEqual(w.document.getElementById('leftButton').disabled, true);
    assert.strictEqual(w.document.getElementById('rightButton').disabled, true);
    assert.ok(w.document.getElementById('invCurTab'));
    assert.ok(w.document.getElementById('invSolvedTab'));
    assert.ok(w.document.getElementById('invMissedTab'));
    assert.ok(w.document.getElementById('invCurDiv'));
    assert.ok(w.document.getElementById('invSolvedDiv'));
    assert.ok(w.document.getElementById('invMissedDiv'));
    assert.strictEqual(ids(w, 'answerBox'), 1);
    assert.strictEqual(ids(w, 'invTabs'), 1);
  } finally { w.close(); }
});

test('defaults to the stored current quiz and updates the start screen in place', function () {
  const w = makeShellWindow();
  try {
    w.initAlphashark();
    assert.strictEqual(w.alphashark.quizid, 42);
    assert.strictEqual(w.document.getElementById('alphasharkQuizName').textContent, 'Default Quiz');

    const first = w.alphashark;
    w.initAlphashark({ quizid: 99, quizname: 'Another Quiz' });
    assert.strictEqual(w.generatedPanels.length, 1);
    assert.strictEqual(w.alphashark, first);
    assert.strictEqual(w.alphashark.quizid, 99);
    assert.strictEqual(w.document.getElementById('alphasharkQuizName').textContent, 'Another Quiz');
    assert.strictEqual(ids(w, 'answerBox'), 1);
  } finally { w.close(); }
});

test('a different quiz during an active game prompts before replacing', function () {
  const w = makeShellWindow();
  try {
    w.initAlphashark({ quizid: 1, quizname: 'First Quiz' });
    w.alphashark.state = 'active';
    const first = w.alphashark;
    const prompts = [];
    w.confirm = function (message) {
      prompts.push(message);
      return false;
    };

    w.initAlphashark({ quizid: 2, quizname: 'Second Quiz' });
    assert.strictEqual(prompts.length, 1);
    assert.strictEqual(w.alphashark, first);
    assert.strictEqual(w.alphashark.quizid, 1);
    assert.strictEqual(w.alphashark.destroyed, false);

    w.confirm = function (message) {
      prompts.push(message);
      return true;
    };
    w.initAlphashark({ quizid: 2, quizname: 'Second Quiz' });
    assert.strictEqual(prompts.length, 2);
    assert.notStrictEqual(w.alphashark, first);
    assert.strictEqual(first.destroyed, true);
    assert.strictEqual(w.alphashark.quizid, 2);
    assert.strictEqual(w.generatedPanels.length, 1, 'reuses the existing panel');
    assert.strictEqual(ids(w, 'alphasharkWrapper'), 1);
    assert.strictEqual(ids(w, 'answerBox'), 1);
    assert.strictEqual(w.document.getElementById('alphasharkQuizName').textContent, 'Second Quiz');
  } finally { w.close(); }
});

test('adds an Alphashark navbar item before Widgets and starts via the Go path', function () {
  const w = makeShellWindow();
  try {
    const menu = w.document.createElement('ul');
    menu.id = 'menuList';
    ['Basic Quiz', 'Subword Sloth!', 'Wall of Words', 'Cardbox Invaders', 'Widgets']
      .forEach(function (label) {
        var li = w.document.createElement('li');
        var a = w.document.createElement('a');
        a.textContent = label;
        li.appendChild(a);
        menu.appendChild(li);
      });
    w.document.getElementById('root').appendChild(menu);

    const calls = [];
    w.overview = {
      setGoAction: function (data) { calls.push(['setGoAction', data]); },
      go: function (context) { calls.push(['go', context]); }
    };
    w.overviewUI = {
      update: function (type, value) { calls.push(['update', type, value]); }
    };

    w.addAlphasharkNavbarItem();
    w.addAlphasharkNavbarItem();
    const items = Array.from(menu.children).map(function (li) { return li.textContent; });
    assert.deepStrictEqual(items,
      ['Basic Quiz', 'Subword Sloth!', 'Wall of Words', 'Cardbox Invaders', 'Alphashark\u00a0NEW!', 'Widgets']);
    assert.strictEqual(w.document.querySelectorAll('#navAlphashark').length, 1);
    const navLink = w.document.querySelector('#navAlphashark a');
    assert.strictEqual(navLink.querySelector('span').style.color, 'red');

    navLink.click();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [
      ['setGoAction', { context: 'MY', value: 3 }],
      ['update', 'MY_GO_SET_DEFAULT', 3],
      ['update', 'SEARCH_GO_SET_DEFAULT', 3],
      ['go', 'MY']
    ]);
  } finally { w.close(); }
});

test('panel cleanup destroys the current game', function () {
  const w = makeShellWindow();
  try {
    w.initAlphashark({ quizid: 3, quizname: 'Cleanup Quiz' });
    const game = w.alphashark;
    const renderer = game.renderer;
    assert.ok(renderer);
    w.runPanelCleanup('1_h');
    assert.strictEqual(game.destroyed, true);
    assert.strictEqual(renderer.destroyed, true);
    assert.strictEqual(w.alphashark, null);
  } finally { w.close(); }
});

test('removeGamePanelNodes runs cleanup for replaced game panels', function () {
  const w = makeShellWindow();
  try {
    const called = [];
    w.registerPanelCleanup('1_g', function () { called.push('1_g'); });
    w.registerPanelCleanup('1_h', function () { called.push('1_h'); });
    ['1_g', '1_h'].forEach(function (suffix) {
      var node = w.document.createElement('div');
      node.id = 'pan_' + suffix;
      w.document.getElementById('root').appendChild(node);
    });

    w.removeGamePanelNodes('1');

    assert.deepStrictEqual(called, ['1_g', '1_h']);
    assert.strictEqual(w.document.getElementById('pan_1_g'), null);
    assert.strictEqual(w.document.getElementById('pan_1_h'), null);
  } finally { w.close(); }
});

test('the 1_h variant replaces another game panel and runs its cleanup', function () {
  const { w } = createPanelsWindow();
  try {
    w.localStorage.clear();
    w.generatePanel(1, {
      contentClass: 'panelContentDefault',
      title: 'Wall of Words',
      variant: 'g',
      closeButton: false,
      refreshButton: false,
      floatable: true,
      tooltip: ''
    }, 'leftArea');
    assert.ok(w.document.getElementById('pan_1_g'));

    let cleaned = false;
    w.registerPanelCleanup('1_g', function () { cleaned = true; });
    w.generatePanel(1, {
      contentClass: 'panelContentDefault',
      title: 'Alphashark',
      variant: 'h',
      closeButton: false,
      refreshButton: false,
      floatable: true,
      tooltip: ''
    }, 'leftArea');

    assert.strictEqual(cleaned, true);
    assert.strictEqual(w.document.getElementById('pan_1_g'), null);
    assert.ok(w.document.getElementById('pan_1_h'));
    assert.ok(w.document.getElementById('float_button_pan_1_h'));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.getPanelLayout()[0]))
      .filter(function (entry) { return entry[0].indexOf('1_') === 0; }),
      [['1_h', false]]);
  } finally { w.close(); }
});

test('restoring a saved 1_h panel initializes Alphashark, with Basic Quiz fallback', function () {
  const { w } = createPanelsWindow();
  try {
    const calls = [];
    w.initAlphashark = function () { calls.push('alphashark'); };
    w.initBQ = function () { calls.push('basic-quiz'); };

    w.panelFunctionLookup('1_h');
    assert.deepStrictEqual(calls, ['alphashark']);

    delete w.initAlphashark;
    w.panelFunctionLookup('1_h');
    assert.deepStrictEqual(calls, ['alphashark', 'basic-quiz']);
  } finally { w.close(); }
});

test('clearPanel runs a registered cleanup callback', function () {
  const w = makeShellWindow();
  try {
    w.localStorage.setItem('panelPositions', JSON.stringify([[['1_h', false]], [], []]));
    var called = false;
    w.registerPanelCleanup('1_h', function () { called = true; });
    w.clearPanel('1_h');
    assert.strictEqual(called, true);
    assert.strictEqual(w.findPanel('1_h'), false);
  } finally { w.close(); }
});
