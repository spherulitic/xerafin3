// Mobile keyboard resize should not reorder columns or steal input focus (#888).
const fs = require('node:fs');
const path = require('node:path');
const { test, after } = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');

const HTML = path.join(__dirname, '..', 'html');
const indexHtml = fs.readFileSync(path.join(HTML, 'index.htm'), 'utf8');
const JQUERY = path.join(HTML, 'vendor', 'jQuery', 'jquery-3.3.1.min.js');

function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.notStrictEqual(start, -1, 'missing function ' + name);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') {depth++;}
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) {return source.slice(start, i + 1);}
    }
  }
  throw new Error('unterminated function ' + name);
}

const dom = new JSDOM(
  '<!doctype html><html><body>' +
    '<div id="row">' +
      '<div id="leftArea"></div>' +
      '<div id="middleArea"></div>' +
    '</div>' +
  '</body></html>',
  { url: 'http://localhost/', runScripts: 'outside-only' }
);
const w = dom.window;
after(function () { dom.window.close(); });

w.eval(fs.readFileSync(JQUERY, 'utf8'));
w.eval('window.$ = window.jQuery = jQuery;');
w.eval(extractFunction(indexHtml, 'ensureBefore'));
w.eval(extractFunction(indexHtml, 'windowWidthChanged'));
w.eval(extractFunction(indexHtml, 'handleWindowResize'));

function setWidth(width) {
  Object.defineProperty(w, 'innerWidth', { configurable: true, value: width });
}

test('resizing height only, as when the keyboard opens, does nothing', function () {
  w.lastResizeWidth = 400;
  let mobileCalls = 0;
  let desktopCalls = 0;
  w.isMobile = function () { return true; };
  w.switch_areas = function () { mobileCalls++; };
  w.onResize = function () { desktopCalls++; };
  setWidth(400);
  w.handleWindowResize();
  assert.strictEqual(mobileCalls, 0);
  assert.strictEqual(desktopCalls, 0);

  setWidth(300);
  w.handleWindowResize();
  assert.strictEqual(mobileCalls, 1);
  w.handleWindowResize();
  assert.strictEqual(mobileCalls, 1);

  w.isMobile = function () { return false; };
  setWidth(900);
  w.handleWindowResize();
  assert.strictEqual(desktopCalls, 1);
});

test('already ordered columns are not moved', async function () {
  setWidth(900);
  w.ensureBefore('#middleArea', '#leftArea');
  const row = w.document.getElementById('row');
  assert.deepStrictEqual(
    Array.from(row.children).map(function (el) { return el.id; }),
    ['middleArea', 'leftArea']
  );

  let mutations = 0;
  const observer = new w.MutationObserver(function (records) {
    mutations += records.length;
  });
  observer.observe(row, { childList: true });
  w.ensureBefore('#middleArea', '#leftArea');
  await new Promise(function (resolve) { setTimeout(resolve, 0); });
  assert.strictEqual(mutations, 0);
  observer.disconnect();

  w.ensureBefore('#leftArea', '#middleArea');
  assert.deepStrictEqual(
    Array.from(row.children).map(function (el) { return el.id; }),
    ['leftArea', 'middleArea']
  );
});
