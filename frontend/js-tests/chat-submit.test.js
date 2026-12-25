// The browser only sends chat text; identity and timestamp come from the server (#879).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const CHAT_JS = path.join(__dirname, '..', 'html', 'js', 'chat.js');

test('submitChat posts only chatText', async function () {
  const { w } = createWindow();
  try {
    let captured = null;
    w.fetchWithAuth = function (url, opts) {
      captured = { url: url, opts: opts };
      return Promise.resolve({ ok: true, json: function () { return Promise.resolve({}); } });
    };
    w.eval(fs.readFileSync(CHAT_JS, 'utf8') + '\nwindow.submitChat = submitChat;');

    w.submitChat('hello');

    assert.ok(captured, 'fetchWithAuth was not called');
    assert.strictEqual(captured.url, 'submitChat');
    assert.strictEqual(captured.opts.method, 'POST');
    assert.deepStrictEqual(JSON.parse(captured.opts.body), { chatText: 'hello' });
  } finally {
    w.close();
  }
});
