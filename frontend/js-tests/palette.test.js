// Shared Wall of Words / Cardbox Invaders color palettes (issue #652).
const fs = require('node:fs');
const path = require('node:path');
const { test, after } = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');

const JS = path.join(__dirname, '..', 'html', 'js');
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  runScripts: 'outside-only'
});
const w = dom.window;
after(function () { w.close(); });

function load(code, label) {
  try {
    w.eval(code);
  } catch (e) {
    throw new Error(`failed to load ${label}: ${e.message}`, { cause: e });
  }
}

load(fs.readFileSync(path.join(JS, 'core.xerafin.js'), 'utf8'), 'core.xerafin.js');
load('isMobile = function () { return false; }; function AnswerArea() {}', 'stubs');
load(fs.readFileSync(path.join(JS, 'wordwall.js'), 'utf8') +
     '\nwindow.Wordwall = Wordwall;', 'wordwall.js');
load(fs.readFileSync(path.join(JS, 'invaders.js'), 'utf8') +
     '\nwindow.Invader = Invader;', 'invaders.js');

const config = w.eval('new Config()');

test('shared palettes match the legacy dark and light colors', function () {
  assert.deepStrictEqual(Array.from(config.colorAnswers.dark), [
    'black', 'azure', 'plum', 'palegreen', 'yellowgreen', 'khaki', 'salmon',
    'hotpink', 'crimson', 'magenta', 'chocolate', 'peachpuff', 'mistyrose', 'floralwhite'
  ]);
  assert.deepStrictEqual(Array.from(config.colorAnswers.light), [
    'honeydew', 'black', 'darkviolet', 'darkgreen', 'olivedrab', 'goldenrod',
    'indianred', 'crimson', 'lightcoral', 'chocolate', 'darkorchid',
    'darkslateblue', 'darkslategrey', 'indigo'
  ]);
});

test('Wall of Words picks the shared palette for the selected theme', function () {
  w.xerafin = { config: config };
  w.localStorage.gWordwallTheme = '0';
  var darkWall = new w.Wordwall();
  assert.strictEqual(darkWall.COLOR_LIST, config.colorAnswers.dark);

  w.localStorage.gWordwallTheme = '1';
  var lightWall = new w.Wordwall();
  assert.strictEqual(lightWall.COLOR_LIST, config.colorAnswers.light);
});

test('Cardbox Invaders always uses the dark palette', function () {
  w.xerafin = { config: config };
  w.localStorage.gWordwallTheme = '1';
  var invader = new w.Invader();
  assert.strictEqual(invader.colorList, config.colorAnswers.dark);
});
