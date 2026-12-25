// Alphashark game preferences (#988).
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert');
const { createWindow } = require('./support');

const JS = path.join(__dirname, '..', 'html', 'js');

function loadPrefsScripts(w) {
  w.eval('function Xerafin(){}\n' + fs.readFileSync(path.join(JS, 'core.xerafin.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(JS, 'userPrefs.js'), 'utf8'));
}

function makePrefsWindow() {
  const { w } = createWindow();
  const wrap = w.document.createElement('div');
  wrap.id = 'prefAlphasharkPrefs';
  w.document.body.appendChild(wrap);
  const reset = w.document.createElement('button');
  reset.id = 'prefAlphasharkReset';
  w.document.body.appendChild(reset);
  loadPrefsScripts(w);
  return { w, wrap, reset };
}

test('Alphashark config defaults, normalizes, clamps, and persists the seven notches', function () {
  const { w } = makePrefsWindow();
  try {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.defaultAlphasharkConfig())), {
      v: 1, swimSpeed: 3, spawnSpeed: 3, workload: 3
    });
    const normalized = w.normalizeAlphasharkConfig({
      swimSpeed: -5, spawnSpeed: 99, workload: '4'
    });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(normalized)), {
      v: 1, swimSpeed: 0, spawnSpeed: 6, workload: 4
    });
    const fallback = w.normalizeAlphasharkConfig({
      swimSpeed: 'nope', spawnSpeed: null, workload: ''
    });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(fallback)),
      JSON.parse(JSON.stringify(w.defaultAlphasharkConfig())));

    w.saveAlphasharkConfig({ swimSpeed: 0, spawnSpeed: 6, workload: 2 });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.getAlphasharkConfig())), {
      v: 1, swimSpeed: 0, spawnSpeed: 6, workload: 2
    });
    w.localStorage.gAlphasharkConfig = 'not json';
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.getAlphasharkConfig())),
      JSON.parse(JSON.stringify(w.defaultAlphasharkConfig())));
  } finally { w.close(); }
});

test('notch positions map to symmetric scheduler factors with defaults at 1.0x', function () {
  const { w } = makePrefsWindow();
  try {
    assert.strictEqual(w.alphasharkNotchFactor(0), 0.6);
    assert.strictEqual(w.alphasharkNotchFactor(3), 1);
    assert.strictEqual(w.alphasharkNotchFactor(6), 1.4);
    assert.ok(w.alphasharkNotchFactor(2) < 1);
    assert.ok(w.alphasharkNotchFactor(4) > 1);

    w.saveAlphasharkConfig({ swimSpeed: 0, spawnSpeed: 6, workload: 3 });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.getAlphasharkSchedulerConfig())), {
      swimSpeedFactor: 0.6,
      spawnSpeedFactor: 1.4,
      workloadFactor: 1
    });
  } finally { w.close(); }
});

test('preferences UI renders three seven-notch sliders and saves changes', function () {
  const { w, wrap, reset } = makePrefsWindow();
  try {
    w.createAlphasharkPrefs();
    const inputs = wrap.querySelectorAll('.prefAlphasharkNotch');
    assert.strictEqual(inputs.length, 3);
    inputs.forEach(function (input) {
      assert.strictEqual(input.type, 'range');
      assert.strictEqual(input.min, '0');
      assert.strictEqual(input.max, '6');
      assert.strictEqual(input.step, '1');
      assert.strictEqual(input.value, '3');
    });
    assert.deepStrictEqual(Array.from(wrap.querySelectorAll('.prefAlphasharkPrefLabel'),
      function (node) { return node.textContent; }),
      ['Swim speed', 'Spawn frequency', 'Shark workload']);
    assert.deepStrictEqual(Array.from(wrap.querySelectorAll('.prefAlphasharkEnd'),
      function (node) { return node.textContent; }),
      ['Slower', 'Faster', 'Slower', 'Faster', 'Lighter', 'Heavier']);
    assert.strictEqual(wrap.querySelectorAll('datalist option').length, 21);

    inputs[0].value = '6';
    inputs[0].dispatchEvent(new w.Event('input', { bubbles: true }));
    inputs[2].value = '0';
    inputs[2].dispatchEvent(new w.Event('change', { bubbles: true }));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.getAlphasharkConfig())), {
      v: 1, swimSpeed: 6, spawnSpeed: 3, workload: 0
    });

    reset.click();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(w.getAlphasharkConfig())),
      JSON.parse(JSON.stringify(w.defaultAlphasharkConfig())));
    assert.deepStrictEqual(Array.from(wrap.querySelectorAll('.prefAlphasharkNotch'),
      function (input) { return input.value; }), ['3', '3', '3']);
  } finally { w.close(); }
});
