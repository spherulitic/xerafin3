// Closet "Off" preference (issue #857).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const JS = path.join(__dirname, '..', 'html', 'js');
const LAYOUT = fs.readFileSync(path.join(JS, 'xerafinLayout.js'), 'utf8');
const CARD_BOX_STATS = fs.readFileSync(path.join(JS, 'cardboxStats.js'), 'utf8');

function renderSettings(closet) {
  const { dom, w } = createWindow();
  w.manageParams = w.document.createElement('div');
  w.manageParams.id = 'manageParams';
  w.document.body.appendChild(w.manageParams);
  w.keycloak = {
    tokenParsed: {
      cardboxPrefs: {
        closet: closet,
        reschedHrs: 24,
        newWordsAtOnce: 4,
        cb0max: 200,
        schedVersion: 99,
        newWordCardbox: 0
      }
    }
  };
  w.eval(LAYOUT);
  w.eval(CARD_BOX_STATS);
  w.generateSchedInfo = function () {};
  w.generateCardboxSettings();
  return { dom, w };
}

test('closet dropdown keeps 1..20 and adds Off with value 100', function () {
  const { dom, w } = renderSettings('20');
  try {
    const options = Array.from(w.document.querySelectorAll('#prefClosetInput option'))
      .map(function (o) { return [o.text, o.value]; });
    assert.deepStrictEqual(options.slice(0, 20),
      Array.from({ length: 20 }, function (_, i) { return [String(i + 1), String(i + 1)]; }));
    assert.deepStrictEqual(options[20], ['Off', '100']);
  } finally { dom.window.close(); }
});

test('stored closet 100 displays as Off instead of 101', function () {
  const { dom, w } = renderSettings('100');
  try {
    assert.strictEqual(w.$('#prefClosetInput').val(), '100');
    assert.strictEqual(w.$('#prefClosetInput option:selected').text(), 'Off');
    assert.strictEqual(w.$('#prefClosetValue').text(), 'Off');
    assert.doesNotMatch(w.$('#prefClosetS1').text(), /through cardbox/);
    assert.match(w.$('#prefClosetS1').text(), /closet turned off/);
    assert.strictEqual(w.$('#prefClosetStatus').css('display'), 'none');
  } finally { dom.window.close(); }
});

test('numeric closet keeps existing cardbox copy and value', function () {
  const { dom, w } = renderSettings('20');
  try {
    assert.strictEqual(w.$('#prefClosetInput').val(), '20');
    assert.strictEqual(w.$('#prefClosetValue').text(), '21');
    assert.match(w.$('#prefClosetS1').text(), /through cardbox $/);
    assert.notStrictEqual(w.$('#prefClosetStatus').css('display'), 'none');
  } finally { dom.window.close(); }
});

test('changing closet between Off and numeric updates copy and saves 100', function () {
  const { dom, w } = renderSettings('20');
  try {
    w.$('#prefClosetInput').val('100').trigger('change');
    assert.strictEqual(w.$('#prefClosetValue').text(), 'Off');
    assert.strictEqual(w.$('#prefClosetStatus').css('display'), 'none');

    w.$('#prefClosetInput').val('5').trigger('change');
    assert.strictEqual(w.$('#prefClosetValue').text(), '6');
    assert.notStrictEqual(w.$('#prefClosetStatus').css('display'), 'none');
    assert.match(w.$('#prefClosetS1').text(), /through cardbox $/);

    w.$('#prefClosetInput').val('100');
    let sent = null;
    w.appendDebugLog = function () {};
    w.$.ajax = function (opts) { sent = opts; };
    w.setPrefs();
    assert.strictEqual(JSON.parse(sent.data).closet, '100');
  } finally { dom.window.close(); }
});
