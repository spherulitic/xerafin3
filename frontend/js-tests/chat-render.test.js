// Chat rendering safety and the Sloth marker (issue #880).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const CHAT_JS = path.join(__dirname, '..', 'html', 'js', 'chat.js');
const EMOJI_JS = path.join(__dirname, '..', 'html', 'js', 'emojiParse.js');

function loadChat() {
  const { w } = createWindow();
  w.eval(fs.readFileSync(CHAT_JS, 'utf8') + '\nwindow.renderChatText = renderChatText;');
  w.eval(fs.readFileSync(EMOJI_JS, 'utf8') + '\nwindow.parseEmoji = parseEmoji;');
  return w;
}

function render(w, text) {
  const el = w.document.createElement('div');
  w.renderChatText(el, text);
  return el;
}

test('plain text and numeric entities render as text', function () {
  const w = loadChat();
  try {
    const el = render(w, 'face &#x1f61a; key &#x31;&#x20e3; dec &#128512;');
    const expected = 'face ' + String.fromCodePoint(0x1f61a) +
      ' key ' + String.fromCodePoint(0x31) + String.fromCodePoint(0x20e3) +
      ' dec ' + String.fromCodePoint(0x1f600);
    assert.strictEqual(el.textContent, expected);
    assert.strictEqual(el.children.length, 0);
  } finally {
    w.close();
  }
});

test('parseEmoji output renders as emoji, including multi-reference sequences', function () {
  const w = loadChat();
  try {
    const stored = w.parseEmoji('smile :) key :one: love :catlove:');
    assert.match(stored, /&#x1f600;/);
    assert.match(stored, /&#x31;&#x20e3;/);
    const el = render(w, stored);
    assert.strictEqual(el.children.length, 0);
    assert.strictEqual(el.textContent,
      'smile ' + String.fromCodePoint(0x1f600) +
      ' key ' + String.fromCodePoint(0x31) + String.fromCodePoint(0x20e3) +
      ' love ' + String.fromCodePoint(0x1f63b));
  } finally {
    w.close();
  }
});

test('invalid or out-of-range numeric references stay literal', function () {
  const w = loadChat();
  try {
    const el = render(w, '&#x110000; &#xD800; &#x;');
    assert.strictEqual(el.textContent, '&#x110000; &#xD800; &#x;');
    assert.strictEqual(el.children.length, 0);
  } finally {
    w.close();
  }
});

test('HTML in chat text is rendered as text', function () {
  const w = loadChat();
  const payloads = [
    '<img src=x onerror="alert(1)">',
    '<script>alert(1)</script>',
    '<a href="https://evil.example">click</a>',
    '<svg onload=alert(1)>',
    '<iframe src="https://evil.example"></iframe>'
  ];
  try {
    for (const payload of payloads) {
      const el = render(w, payload);
      assert.strictEqual(el.textContent, payload);
      assert.strictEqual(el.children.length, 0, 'no elements created for ' + payload);
    }
    const encoded = render(w, '&#x3c;script&#x3e;alert(1)&#x3c;/script&#x3e;');
    assert.strictEqual(encoded.textContent, '<script>alert(1)</script>');
    assert.strictEqual(encoded.children.length, 0);
  } finally {
    w.close();
  }
});

test('the sloth marker becomes a button that calls initSloth with the alpha', function () {
  const w = loadChat();
  try {
    const calls = [];
    w.initSloth = function () { calls.push(Array.prototype.slice.call(arguments)); };
    const el = render(w, 'try [[sloth:cfiktu]] now');
    w.document.body.appendChild(el);
    const buttons = el.querySelectorAll('button.chatSlothLink');
    assert.strictEqual(buttons.length, 1);
    const btn = buttons[0];
    assert.strictEqual(btn.textContent, 'CFIKTU');
    assert.strictEqual(btn.getAttribute('data-sloth-alpha'), 'CFIKTU');
    assert.strictEqual(btn.getAttribute('onclick'), null);
    assert.strictEqual(el.textContent, 'try CFIKTU now');
    btn.click();
    assert.deepStrictEqual(calls, [['CFIKTU']]);
  } finally {
    w.close();
  }
});

test('malformed sloth markers stay literal text', function () {
  const w = loadChat();
  const bad = [
    '[[sloth:]]',
    '[[sloth:ABCDEFGHIJKLMNOPQRSTUVWXYZ]]',
    '[[sloth:ab-cd]]',
    '[[sloth:ABC]',
    '[[sloth:ABC<script>]]'
  ];
  try {
    for (const text of bad) {
      const el = render(w, text);
      assert.strictEqual(el.children.length, 0, text + ' should not create elements');
      assert.strictEqual(el.textContent, text);
    }
    const nested = render(w, '&#x5b;&#x5b;sloth:ABC&#x5d;&#x5d;');
    assert.strictEqual(nested.children.length, 0);
    assert.strictEqual(nested.textContent, '[[sloth:ABC]]');
  } finally {
    w.close();
  }
});

test('createChatCol renders name and text without HTML', function () {
  const w = loadChat();
  try {
    w.keycloak = { tokenParsed: { sub: 'me' } };
    const parent = w.document.createElement('div');
    parent.id = 'rowparent';
    w.document.body.appendChild(parent);
    w.createChatCol({
      name: '<b>Alice</b>',
      chatText: '<img src=x onerror=alert(1)> [[sloth:AAIINR]]',
      chatUser: 'someone'
    }, 'chatcol1', 'rowparent');
    const col = w.document.getElementById('chatcol1');
    const nameDiv = col.querySelector('.chatTextName');
    const textDiv = col.querySelector('.chatTextCol');
    assert.strictEqual(nameDiv.textContent, '<b>Alice</b>');
    assert.strictEqual(nameDiv.children.length, 0);
    assert.strictEqual(textDiv.querySelectorAll('img, script, b').length, 0);
    assert.strictEqual(textDiv.querySelectorAll('button.chatSlothLink').length, 1);
    assert.strictEqual(textDiv.querySelector('button.chatSlothLink').textContent, 'AAIINR');
    assert.match(textDiv.textContent, /<img src=x onerror=alert\(1\)>/);
  } finally {
    w.close();
  }
});

test('createXeraCol renders the broadcast text with the marker', function () {
  const w = loadChat();
  try {
    const parent = w.document.createElement('div');
    parent.id = 'xerarow';
    w.document.body.appendChild(parent);
    w.createXeraCol({
      name: 'Xerafin',
      chatText: 'record <b>x</b> [[sloth:AAIINR]]',
      chatUser: '1'
    }, 'xeracol1', 'xerarow');
    const col = w.document.getElementById('xeracol1');
    assert.strictEqual(col.querySelectorAll('b').length, 0);
    assert.strictEqual(col.querySelectorAll('button.chatSlothLink').length, 1);
    assert.match(col.textContent, /record <b>x<\/b> AAIINR/);
  } finally {
    w.close();
  }
});
