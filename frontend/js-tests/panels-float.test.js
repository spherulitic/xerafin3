// Floating quiz panels (issue #836).
const fs = require('node:fs');
const path = require('node:path');
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const { createPanelsWindow } = require('./support');

const { w } = createPanelsWindow();
w.eval(
  fs.readFileSync(path.join(__dirname, '..', 'html', 'js', 'proto.xeraPanelUI.js'), 'utf8') +
  '\nwindow.XeraPanelUI = XeraPanelUI;'
);
after(function () { w.close(); });

beforeEach(function () {
  ['leftArea', 'middleArea', 'rightArea'].forEach(function (id) {
    w.document.getElementById(id).innerHTML = '';
  });
  w.localStorage.clear();
  w.resetFloatingState();
  w.innerWidth = 1024;
});

function makePanel(variant, floatable) {
  w.generatePanel('1', {
    contentClass: 'panelContentDefault',
    title: 'Test Game',
    variant: variant,
    closeButton: false,
    refreshButton: false,
    floatable: floatable,
    tooltip: ''
  }, 'leftArea');
}

function panel(suffix) {
  return w.document.getElementById('pan_' + suffix);
}

function button(suffix) {
  return w.document.getElementById('float_button_pan_' + suffix);
}

function heading(suffix) {
  return w.document.getElementById('heading_text_pan_' + suffix);
}

test('only floatable panels get the expand button', function () {
  makePanel('a', true);
  assert.ok(button('1_a'));
  assert.match(button('1_a').className, /panelFloatBtn/);

  w.document.getElementById('leftArea').innerHTML = '';
  makePanel('c', false);
  assert.strictEqual(button('1_c'), null);
});

test('toggle adds and removes the floating class and backdrop', function () {
  makePanel('a', true);

  w.togglePanelFloat('1_a');
  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), true);
  assert.ok(w.document.getElementById('panelFloatBackdrop'));
  assert.strictEqual(heading('1_a').classList.contains('dragMe'), false);
  assert.strictEqual(button('1_a').getAttribute('aria-pressed'), 'true');
  assert.match(button('1_a').innerHTML, /glyphicon-resize-small/);

  w.togglePanelFloat('1_a');
  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), false);
  assert.strictEqual(w.document.getElementById('panelFloatBackdrop'), null);
  assert.strictEqual(heading('1_a').classList.contains('dragMe'), true);
  assert.strictEqual(button('1_a').getAttribute('aria-pressed'), 'false');
  assert.match(button('1_a').innerHTML, /glyphicon-resize-full/);
});

test('clicking the backdrop docks the panel', function () {
  makePanel('a', true);
  w.togglePanelFloat('1_a');

  w.document.getElementById('panelFloatBackdrop').click();

  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), false);
  assert.strictEqual(w.document.getElementById('panelFloatBackdrop'), null);
});

test('disabling the float button docks an expanded panel', function () {
  makePanel('a', true);
  w.togglePanelFloat('1_a');

  w.setPanelFloatEnabled('1_a', false);
  assert.strictEqual(button('1_a').disabled, true);
  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), false);
  assert.strictEqual(w.document.getElementById('panelFloatBackdrop'), null);

  w.setPanelFloatEnabled('1_a', true);
  assert.strictEqual(button('1_a').disabled, false);
});

test('the public helper reports floating state', function () {
  makePanel('a', true);

  assert.strictEqual(w.xerafin.floatPanel.isFloating('1_a'), false);
  w.togglePanelFloat('1_a');
  assert.strictEqual(w.xerafin.floatPanel.isFloating('1_a'), true);
  w.dockPanel();
  assert.strictEqual(w.xerafin.floatPanel.isFloating('1_a'), false);
});

test('clearing a floating panel resets the shell', function () {
  makePanel('a', true);
  w.togglePanelFloat('1_a');

  w.clearPanel('1_a');

  assert.strictEqual(w.document.getElementById('panelFloatBackdrop'), null);
  assert.strictEqual(w.xerafin.floatPanel.isFloating('1_a'), false);
});

test('shrinking below the desktop breakpoint docks the panel', function () {
  makePanel('a', true);
  w.togglePanelFloat('1_a');

  w.innerWidth = 800;
  w.handleFloatViewportChange();

  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), false);
  assert.strictEqual(w.document.getElementById('panelFloatBackdrop'), null);
});

test('a panel does not float below the desktop breakpoint', function () {
  makePanel('a', true);
  w.innerWidth = 800;

  w.togglePanelFloat('1_a');

  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), false);
  assert.strictEqual(w.document.getElementById('panelFloatBackdrop'), null);
});

test('XeraPanelUI passes floatable through to the panel', function () {
  new w.XeraPanelUI({
    id: 'basicQuizUI',
    title: 'Basic Quiz',
    targetPanel: '1',
    variant: 'a',
    floatable: true
  });

  assert.ok(button('1_a'));
});

test('disabling with keepFloating leaves the panel floating', function () {
  makePanel('a', true);
  w.togglePanelFloat('1_a');

  w.setPanelFloatEnabled('1_a', false, true);

  assert.strictEqual(button('1_a').disabled, true);
  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), true);
  assert.strictEqual(w.xerafin.floatPanel.isFloating('1_a'), true);
});

test('a locked floating panel refuses to dock', function () {
  makePanel('a', true);
  w.togglePanelFloat('1_a');

  w.xerafin.floatPanel.setLocked('1_a', true);
  assert.strictEqual(w.xerafin.floatPanel.isLocked('1_a'), true);

  w.dockPanel('1_a');
  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), true);

  w.document.getElementById('panelFloatBackdrop').click();
  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), true);

  w.innerWidth = 800;
  w.handleFloatViewportChange();
  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), true);
});

test('unlocking lets the panel dock again', function () {
  makePanel('a', true);
  w.togglePanelFloat('1_a');
  w.xerafin.floatPanel.setLocked('1_a', true);

  w.xerafin.floatPanel.setLocked('1_a', false);
  w.dockPanel('1_a');

  assert.strictEqual(panel('1_a').classList.contains('panelFloating'), false);
  assert.strictEqual(w.xerafin.floatPanel.isLocked('1_a'), false);
});

test('resetting a floating panel clears its lock', function () {
  makePanel('a', true);
  w.togglePanelFloat('1_a');
  w.xerafin.floatPanel.setLocked('1_a', true);

  w.clearPanel('1_a');

  assert.strictEqual(w.xerafin.floatPanel.isLocked('1_a'), false);
  assert.strictEqual(w.document.getElementById('panelFloatBackdrop'), null);
});
