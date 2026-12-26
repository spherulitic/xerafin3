// Chat submission: body contract (#879) and local 400 rejection notice (#905).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const CHAT_JS = path.join(__dirname, '..', 'html', 'js', 'chat.js');

function loadChat() {
  const { w } = createWindow();
  w.eval(
    fs.readFileSync(CHAT_JS, 'utf8') +
    '\nwindow.submitChat = submitChat;' +
    '\nwindow.displayChats = displayChats;' +
    '\nwindow.showChatNotice = showChatNotice;' +
    '\nwindow.startChat = startChat;'
  );
  return w;
}

function makeNoticeDom(w) {
  w.document.body.innerHTML =
    '<div id="content_pan_2">' +
      '<div id="chatRegion">' +
        '<div class="input-group"><input id="chatBox"></div>' +
        '<div id="chatNotice" class="chatNotice" role="status" ' +
          'aria-live="polite" hidden></div>' +
        '<div id="chatDisplayBox"><div id="chatTable"></div></div>' +
      '</div>' +
      '<div id="chatServerTime"></div>' +
    '</div>';
}

function fakeResponse(status, body, opts) {
  opts = opts || {};
  const response = {
    ok: status >= 200 && status < 300,
    status: status
  };
  if (!opts.noJson) {
    response.json = function () {
      if (opts.invalidJson) {
        return Promise.reject(new SyntaxError('not json'));
      }
      return Promise.resolve(body);
    };
  }
  return response;
}

function stubFetch(w, response) {
  w.fetchWithAuth = function () {
    return Promise.resolve(response);
  };
}

test('submitChat posts only chatText', async function () {
  const w = loadChat();
  try {
    let captured = null;
    w.fetchWithAuth = function (url, opts) {
      captured = { url: url, opts: opts };
      return Promise.resolve(fakeResponse(200, {}));
    };
    const result = await w.submitChat('hello');

    assert.ok(captured, 'fetchWithAuth was not called');
    assert.strictEqual(captured.url, 'submitChat');
    assert.strictEqual(captured.opts.method, 'POST');
    assert.deepStrictEqual(JSON.parse(captured.opts.body), { chatText: 'hello' });
    assert.strictEqual(result.ok, true);
  } finally {
    w.close();
  }
});

test('a 400 shows the server error in a local text notice', async function () {
  const w = loadChat();
  try {
    makeNoticeDom(w);
    stubFetch(w, fakeResponse(400, { error: 'chat message may not contain HTML' }));

    const result = await w.submitChat('hi');

    const notice = w.document.getElementById('chatNotice');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.status, 400);
    assert.strictEqual(result.error, 'chat message may not contain HTML');
    assert.strictEqual(notice.hidden, false);
    assert.strictEqual(notice.textContent,
      'Your message was not sent: chat message may not contain HTML');
    assert.strictEqual(notice.children.length, 0);
  } finally {
    w.close();
  }
});

test('server error text is rendered as text, never HTML', async function () {
  const w = loadChat();
  try {
    makeNoticeDom(w);
    stubFetch(w, fakeResponse(400, { error: '<img src=x onerror=alert(1)>' }));

    await w.submitChat('hi');

    const notice = w.document.getElementById('chatNotice');
    assert.strictEqual(notice.hidden, false);
    assert.strictEqual(notice.textContent,
      'Your message was not sent: <img src=x onerror=alert(1)>');
    assert.strictEqual(notice.children.length, 0);
    assert.strictEqual(w.document.querySelectorAll('#chatNotice img').length, 0);
  } finally {
    w.close();
  }
});

test('a 400 with a missing or unusable body uses the generic fallback', async function () {
  const cases = [
    { name: 'invalid JSON', response: fakeResponse(400, null, { invalidJson: true }) },
    { name: 'no json method', response: fakeResponse(400, null, { noJson: true }) },
    { name: 'empty body', response: fakeResponse(400, null) },
    { name: 'missing error', response: fakeResponse(400, {}) },
    { name: 'non-string error', response: fakeResponse(400, { error: 42 }) },
    { name: 'blank error', response: fakeResponse(400, { error: '   ' }) }
  ];
  for (const c of cases) {
    const w = loadChat();
    try {
      makeNoticeDom(w);
      stubFetch(w, c.response);

      const result = await w.submitChat('hi');

      const notice = w.document.getElementById('chatNotice');
      assert.strictEqual(result.ok, false, c.name);
      assert.strictEqual(notice.hidden, false, c.name);
      assert.strictEqual(notice.textContent,
        'Your message was not sent (HTTP 400)', c.name);
    } finally {
      w.close();
    }
  }
});

test('a successful submit shows no notice and clears an earlier one', async function () {
  const w = loadChat();
  try {
    makeNoticeDom(w);
    stubFetch(w, fakeResponse(400, { error: 'chat message may not contain HTML' }));
    await w.submitChat('bad <b>text</b>');
    assert.strictEqual(w.document.getElementById('chatNotice').hidden, false);

    stubFetch(w, fakeResponse(200, {}));
    const result = await w.submitChat('good text');

    const notice = w.document.getElementById('chatNotice');
    assert.strictEqual(result.ok, true);
    assert.strictEqual(notice.hidden, true);
    assert.strictEqual(notice.textContent, '');
  } finally {
    w.close();
  }
});

test('non-400 failures do not show the rejection notice', async function () {
  const w = loadChat();
  try {
    makeNoticeDom(w);
    const originalError = w.console.error;
    w.console.error = function () {};
    try {
      stubFetch(w, fakeResponse(500, { error: 'database error' }));
      const result = await w.submitChat('hi');

      const notice = w.document.getElementById('chatNotice');
      assert.strictEqual(result.ok, false);
      assert.strictEqual(notice.hidden, true);
      assert.strictEqual(notice.textContent, '');
    } finally {
      w.console.error = originalError;
    }
  } finally {
    w.close();
  }
});

test('the notice survives the chat poll that clears the chat table', async function () {
  const w = loadChat();
  try {
    makeNoticeDom(w);
    w.eval('chatQueue = []; CHAT_QUEUE_MAX_LENGTH = 150; mostRecent = 0; lastReadRow = 0;');
    w.updateChats = function () {};
    w.showChatNotice('Your message was not sent: chat message may not contain HTML');

    w.displayChats([[], 0, Date.now()], 200);

    const notice = w.document.getElementById('chatNotice');
    assert.strictEqual(w.document.getElementById('chatTable').innerHTML, '');
    assert.strictEqual(notice.hidden, false);
    assert.strictEqual(notice.textContent,
      'Your message was not sent: chat message may not contain HTML');
  } finally {
    w.close();
  }
});

test('startChat creates the notice outside the polled chat table', function () {
  const w = loadChat();
  try {
    w.generatePanel = function () {
      const content = w.document.createElement('div');
      content.id = 'content_pan_2';
      w.document.getElementById('root').appendChild(content);
    };
    w.getInitChats = function () {};
    w.getLoggedInUsers = function () {};

    w.startChat();

    const notice = w.document.getElementById('chatNotice');
    assert.ok(notice, 'chatNotice was not created');
    assert.strictEqual(notice.parentElement.id, 'chatRegion');
    assert.strictEqual(notice.closest('#chatTable'), null);
    assert.strictEqual(notice.getAttribute('role'), 'status');
    assert.strictEqual(notice.getAttribute('aria-live'), 'polite');
    assert.strictEqual(notice.hidden, true);
    assert.strictEqual(notice.textContent, '');
  } finally {
    w.close();
  }
});
