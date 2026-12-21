// Frontend feature flags and gated script loading (#937).
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { test } = require('node:test');
const assert = require('node:assert');

const JS = path.join(__dirname, '..', 'html', 'js');
const FEATURES = fs.readFileSync(path.join(JS, 'core.features.js'), 'utf8');
const XSCRIPTS = fs.readFileSync(path.join(JS, 'core.xScripts.js'), 'utf8');
const XERAFIN = fs.readFileSync(path.join(JS, 'core.xerafin.js'), 'utf8');
const UTIL = fs.readFileSync(path.join(JS, 'util.general.js'), 'utf8');

function makeWindow(env, storage) {
  const dom = new JSDOM(
    '<!doctype html><html><body></body></html>',
    { url: 'http://localhost/', runScripts: 'outside-only' }
  );
  const w = dom.window;
  if (typeof env !== 'undefined') { w.XERAFIN_ENV = env; }
  Object.keys(storage || {}).forEach(function (key) {
    w.localStorage.setItem(key, storage[key]);
  });
  w.eval(FEATURES);
  return { dom, w };
}

test('alphashark is off without a build environment', function () {
  const { dom, w } = makeWindow();
  try {
    assert.strictEqual(w.xerafinFeatures.enabled('alphashark'), false);
  } finally { dom.window.close(); }
});

test('dev enables alphashark and prod disables it', function () {
  const dev = makeWindow('dev');
  const prod = makeWindow('prod');
  try {
    assert.strictEqual(dev.w.xerafinFeatures.enabled('alphashark'), true);
    assert.strictEqual(prod.w.xerafinFeatures.enabled('alphashark'), false);
  } finally {
    dev.dom.window.close();
    prod.dom.window.close();
  }
});

test('localStorage override wins over the build default', function () {
  const prod = makeWindow('prod', { alphasharkEnabled: 'true' });
  const dev = makeWindow('dev', { alphasharkEnabled: 'false' });
  try {
    assert.strictEqual(prod.w.xerafinFeatures.enabled('alphashark'), true);
    assert.strictEqual(dev.w.xerafinFeatures.enabled('alphashark'), false);
    assert.strictEqual(prod.w.xerafinFeatures.enabled('unknownFeature'), false);
  } finally {
    prod.dom.window.close();
    dev.dom.window.close();
  }
});

test('feature-gated scripts are not requested while the flag is off', async function () {
  const { dom, w } = makeWindow('prod');
  try {
    w.$ = { ajaxSetup: function () {} };
    w.eval(XSCRIPTS);
    const scripts = new w.XScripts({ logged: false });
    const loaded = [];
    scripts.loadScript = function (d) {
      loaded.push(d.title);
      return Promise.resolve(true);
    };

    await scripts.loadGroup({
      group: 'Apps',
      files: [
        { title: 'base' },
        { title: 'alphashark', feature: 'alphashark' }
      ]
    });
    assert.deepStrictEqual(loaded, ['base']);

    w.localStorage.setItem('alphasharkEnabled', 'true');
    await scripts.loadGroup({
      group: 'Apps',
      files: [
        { title: 'base' },
        { title: 'alphashark', feature: 'alphashark' }
      ]
    });
    assert.deepStrictEqual(loaded, ['base', 'base', 'alphashark']);
  } finally { dom.window.close(); }
});

test('activeApps appends Alphashark only when enabled and keeps existing indexes', function () {
  const off = makeWindow('prod');
  const on = makeWindow('prod', { alphasharkEnabled: 'true' });
  try {
    off.w.eval(XERAFIN);
    on.w.eval(XERAFIN);

    function appNames(apps) {
      return Array.from(apps, function (app) { return app[0]; });
    }

    const offConfig = {};
    off.w.Config.prototype.popConstants.call(offConfig);
    assert.deepStrictEqual(appNames(offConfig.activeApps),
                           ['Basic Quiz', 'Wall of Words', 'Cardbox Invaders']);

    const onConfig = {};
    on.w.Config.prototype.popConstants.call(onConfig);
    assert.deepStrictEqual(appNames(onConfig.activeApps),
                           ['Basic Quiz', 'Wall of Words', 'Cardbox Invaders', 'Alphashark']);
    assert.strictEqual(onConfig.activeApps[3][1], 'initAlphashark');
  } finally {
    off.dom.window.close();
    on.dom.window.close();
  }
});

test('normalizeAppIndex keeps a saved menu selection in range', function () {
  const { dom, w } = makeWindow();
  try {
    w.eval(UTIL);
    assert.strictEqual(w.normalizeAppIndex(2, 3), 2);
    assert.strictEqual(w.normalizeAppIndex(3, 3), 0);
    assert.strictEqual(w.normalizeAppIndex('nope', 3), 0);
    assert.strictEqual(w.normalizeAppIndex(-1, 4), 0);
  } finally { dom.window.close(); }
});
