// Keyboard shortcuts in Basic Quiz and Sloth inputs. Shortcuts must work even
// when the UA-based isMobile() flag is true (for example Android desktop mode).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createWindow } = require('./support');

const JS = path.join(__dirname, '..', 'html', 'js');

function load(w, file, exportLine) {
  w.eval(fs.readFileSync(path.join(JS, file), 'utf8') + '\n' + exportLine);
}

function press(w, input, key, options) {
  const event = new w.KeyboardEvent('keydown', Object.assign({
    key: key,
    bubbles: true,
    cancelable: true
  }, options || {}));
  input.dispatchEvent(event);
  return event;
}

function makeQInputs(w) {
  w.isMobile = function () { return true; };
  load(w, 'frag.qInputs.js', 'window.QInputs = QInputs;');
  const inputs = new w.QInputs({ id: 'QInputs', pare: 'root' });
  const actions = [];
  inputs.action = function (type, data) {
    actions.push(data === undefined ? [type] : [type, data]);
  };
  return { inputs, actions };
}

test('QInputs space submits the answer even when isMobile() is true', function () {
  const { w } = createWindow();
  try {
    const { inputs, actions } = makeQInputs(w);
    inputs.answerInput.value = 'test';

    const event = press(w, inputs.answerInput, ' ');

    assert.strictEqual(event.defaultPrevented, true);
    assert.deepStrictEqual(actions, [['INP_CHK_ANS', 'TEST']]);
  } finally {
    w.close();
  }
});

test('QInputs enter still submits the answer', function () {
  const { w } = createWindow();
  try {
    const { inputs, actions } = makeQInputs(w);
    inputs.answerInput.value = 'retain';

    press(w, inputs.answerInput, 'Enter');

    assert.deepStrictEqual(actions, [['INP_CHK_ANS', 'RETAIN']]);
  } finally {
    w.close();
  }
});

test('QInputs backslash marks correct and advances when already complete', function () {
  const { w } = createWindow();
  try {
    const { inputs, actions } = makeQInputs(w);

    const first = press(w, inputs.answerInput, '\\');
    assert.strictEqual(first.defaultPrevented, true);
    assert.strictEqual(inputs.state, 1);
    assert.deepStrictEqual(actions, [['INP_MRK_COR']]);

    press(w, inputs.answerInput, '\\');
    assert.deepStrictEqual(actions, [['INP_MRK_COR'], ['INP_CHK_ANS', '']]);
  } finally {
    w.close();
  }
});

test('QInputs slash marks wrong and advances when already complete', function () {
  const { w } = createWindow();
  try {
    const { inputs, actions } = makeQInputs(w);

    const first = press(w, inputs.answerInput, '/');
    assert.strictEqual(first.defaultPrevented, true);
    assert.strictEqual(inputs.state, 2);
    assert.deepStrictEqual(actions, [['INP_MRK_WNG']]);

    inputs.toggleDisable = false;
    press(w, inputs.answerInput, '/');
    assert.deepStrictEqual(actions, [['INP_MRK_WNG'], ['INP_CHK_ANS', '']]);
  } finally {
    w.close();
  }
});

test('QInputs slash does nothing while toggling is disabled', function () {
  const { w } = createWindow();
  try {
    const { inputs, actions } = makeQInputs(w);
    inputs.toggleDisable = true;

    const event = press(w, inputs.answerInput, '/');

    assert.strictEqual(event.defaultPrevented, true);
    assert.deepStrictEqual(actions, []);
  } finally {
    w.close();
  }
});

test('QInputs ignores Enter while an IME composition is active', function () {
  const { w } = createWindow();
  try {
    const { inputs, actions } = makeQInputs(w);
    inputs.answerInput.value = 'test';

    const event = press(w, inputs.answerInput, 'Enter', { isComposing: true });

    assert.strictEqual(event.defaultPrevented, false);
    assert.deepStrictEqual(actions, []);
  } finally {
    w.close();
  }
});

test('SlothInputs space and enter submit even when isMobile() is true', function () {
  const { w } = createWindow();
  try {
    w.isMobile = function () { return true; };
    load(w, 'frag.slothInputs.js', 'window.SlothInputs = SlothInputs;');
    const inputs = new w.SlothInputs();
    const actions = [];
    inputs.action = function (type, data) {
    actions.push(data === undefined ? [type] : [type, data]);
  };
    inputs.input.value = ' test ';

    const space = press(w, inputs.input, ' ');
    assert.strictEqual(space.defaultPrevented, true);
    const enter = press(w, inputs.input, 'Enter');
    assert.strictEqual(enter.defaultPrevented, true);

    assert.deepStrictEqual(actions, [
      ['INPUT_CHECK_ANSWER', 'TEST'],
      ['INPUT_CHECK_ANSWER', 'TEST']
    ]);
  } finally {
    w.close();
  }
});
