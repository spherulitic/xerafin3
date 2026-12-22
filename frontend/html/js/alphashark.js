// Alphashark game shell (#937). Gameplay, canvas rendering and study-mode
// submission are added in later stories; this file owns panel creation, the
// start screen, the shared AnswerArea mount, and teardown.
var alphashark;

function alphasharkDefaultQuizInfo() {
  var overview = (typeof xerafin !== 'undefined' && xerafin.storage &&
                  xerafin.storage.data && xerafin.storage.data.overview) || {};
  return {
    quizid: (typeof overview.currentQuiz !== 'undefined' && overview.currentQuiz !== null)
      ? overview.currentQuiz : -1,
    quizname: overview.currentQuizName || 'Cardbox'
  };
}

function normalizeAlphasharkQuizInfo(quizinfo) {
  if (!quizinfo || typeof quizinfo.quizid === 'undefined' || quizinfo.quizid === null) {
    return alphasharkDefaultQuizInfo();
  }
  return {
    quizid: quizinfo.quizid,
    quizname: quizinfo.quizname || 'Cardbox'
  };
}

function Alphashark(quizinfo) {
  var info = normalizeAlphasharkQuizInfo(quizinfo);
  this.panelSuffix = '1_h';
  this.targetDiv = 'content_pan_1_h';
  this.quizid = info.quizid;
  this.quizname = info.quizname;
  this.state = 'ready';
  this.destroyed = false;
  this.answerArea = new AnswerArea(this);
  this.wrapper = null;
  this.stage = null;
  this.startOverlay = null;
  this.sizePrompt = null;
  this.tooSmall = false;
  this.renderer = null;
}

Alphashark.prototype = {
  constructor: Alphashark,

  generateDOM: function () {
    var content = document.getElementById(this.targetDiv);
    if (!content) { return false; }

    var wrapper = document.createElement('div');
    wrapper.id = 'alphasharkWrapper';
    wrapper.className = 'quizContentDark invWrapper alphasharkWrapper';
    content.appendChild(wrapper);

    var stage = document.createElement('div');
    stage.id = 'alphasharkStage';
    stage.className = 'alphasharkStage';
    wrapper.appendChild(stage);

    var canvas = document.createElement('canvas');
    canvas.id = 'alphasharkCanvas';
    canvas.className = 'alphasharkCanvas';
    canvas.setAttribute('aria-hidden', 'true');
    stage.appendChild(canvas);

    var startOverlay = document.createElement('div');
    startOverlay.id = 'alphasharkStartOverlay';
    startOverlay.className = 'alphasharkStartOverlay';
    stage.appendChild(startOverlay);

    var sizePrompt = document.createElement('div');
    sizePrompt.id = 'alphasharkSizePrompt';
    sizePrompt.className = 'alphasharkSizePrompt';
    sizePrompt.hidden = true;
    var sizeTitle = document.createElement('strong');
    sizeTitle.textContent = 'Expand panel to play';
    var sizeBody = document.createElement('span');
    sizeBody.textContent = 'Use the expand icon in the panel header for a larger arena.';
    sizePrompt.appendChild(sizeTitle);
    sizePrompt.appendChild(sizeBody);
    stage.appendChild(sizePrompt);

    this.wrapper = wrapper;
    this.stage = stage;
    this.startOverlay = startOverlay;
    this.sizePrompt = sizePrompt;
    this.renderStartScreen();

    var self = this;
    if (typeof AlphasharkRenderer === 'function') {
      this.renderer = new AlphasharkRenderer(canvas, {
        container: stage,
        getSnapshot: function () { return self.getRenderSnapshot(); },
        onTooSmallChange: function (tooSmall) { self.setTooSmall(tooSmall); }
      });
      this.renderer.start();
    }

    // gCreateElemArray resolves the parent by global name, matching the other
    // AnswerArea users.
    window.alphasharkWrapper = wrapper;
    this.answerArea.addDOM('alphasharkWrapper');
    this.answerArea.setButtonText('Pause', 'End');

    // The shared answer area is visible from the start, but inert until the
    // study adapter and session stories wire it to a game.
    var answerBox = document.getElementById('answerBox');
    if (answerBox) {
      answerBox.disabled = true;
      answerBox.placeholder = 'Alphashark gameplay is on its way';
    }
    var leftButton = document.getElementById('leftButton');
    if (leftButton) { leftButton.disabled = true; }
    var rightButton = document.getElementById('rightButton');
    if (rightButton) { rightButton.disabled = true; }
    return true;
  },

  renderStartScreen: function () {
    var host = this.startOverlay || this.stage;
    if (!host) { return; }
    host.innerHTML = '';

    var card = document.createElement('div');
    card.className = 'alphasharkStart';

    var title = document.createElement('h3');
    title.textContent = 'Alphashark';
    card.appendChild(title);

    var blurb = document.createElement('p');
    blurb.textContent = 'Type every solution for each alphagram to zap its shark.';
    card.appendChild(blurb);

    var quizRow = document.createElement('p');
    quizRow.className = 'alphasharkQuizName';
    quizRow.appendChild(document.createTextNode('Game: '));
    var quizName = document.createElement('strong');
    quizName.id = 'alphasharkQuizName';
    quizName.textContent = this.quizname;
    quizRow.appendChild(quizName);
    card.appendChild(quizRow);

    var status = document.createElement('p');
    status.className = 'alphasharkStatus';
    status.textContent = 'Preparing the reef. Gameplay is still being wired up.';
    card.appendChild(status);

    host.appendChild(card);
  },

  setTooSmall: function (tooSmall) {
    this.tooSmall = !!tooSmall;
    if (this.sizePrompt) { this.sizePrompt.hidden = !this.tooSmall; }
  },

  // The engine/session stories will replace this with engine.getSnapshot().
  getRenderSnapshot: function () {
    return {
      status: 'ready',
      lives: 3,
      score: 0,
      streak: 0,
      sharks: [],
      finished: []
    };
  },

  setQuizInfo: function (quizinfo) {
    var info = normalizeAlphasharkQuizInfo(quizinfo);
    this.quizid = info.quizid;
    this.quizname = info.quizname;
    var quizName = document.getElementById('alphasharkQuizName');
    if (quizName) { quizName.textContent = this.quizname; }
  },

  // Lifecycle scaffolding for later stories. No UI control invokes these yet.
  start: function () {
    if (this.state === 'ready') { this.state = 'active'; }
  },

  pause: function () {
    if (this.state === 'active') { this.state = 'paused'; }
    else if (this.state === 'paused') { this.state = 'active'; }
  },

  end: function () {
    if (this.state === 'active' || this.state === 'paused') { this.state = 'ready'; }
  },

  focus: function () {
    var answerBox = document.getElementById('answerBox');
    if (answerBox && !answerBox.disabled) { answerBox.focus(); }
  },

  destroy: function () {
    if (this.destroyed) { return; }
    this.destroyed = true;
    this.state = 'destroyed';
    if (this.answerArea && typeof this.answerArea.clearAnswersTimer !== 'undefined') {
      clearTimeout(this.answerArea.clearAnswersTimer);
    }
    if (this.renderer) {
      this.renderer.destroy();
      this.renderer = null;
    }
    if (this.wrapper && window.alphasharkWrapper === this.wrapper) {
      try { delete window.alphasharkWrapper; }
      catch (e) { window.alphasharkWrapper = undefined; }
    }
    if (typeof alphashark !== 'undefined' && alphashark === this) {
      alphashark = null;
    }
  }
};

// The top navbar is server-rendered by login/getNavbar, so add Alphashark's
// entry here after the navbar HTML arrives. It uses the same Go ("MY") path
// as the other game entries and is only called when the feature flag is on.
function addAlphasharkNavbarItem() {
  if (document.getElementById('navAlphashark')) { return; }
  var menu = document.getElementById('menuList');
  if (!menu) { return; }

  var item = document.createElement('li');
  item.id = 'navAlphashark';
  var link = document.createElement('a');
  link.href = '#';
  link.textContent = 'Alphashark';
  var newTag = document.createElement('span');
  newTag.style.color = 'red';
  newTag.textContent = '\u00a0NEW!';
  link.appendChild(newTag);
  link.onclick = function (event) {
    if (event) { event.preventDefault(); }
    if (typeof overview !== 'undefined' && overview &&
        typeof overview.setGoAction === 'function') {
      overview.setGoAction({ context: 'MY', value: 3 });
      if (typeof overviewUI !== 'undefined' && overviewUI &&
          typeof overviewUI.update === 'function') {
        overviewUI.update('MY_GO_SET_DEFAULT', 3);
        overviewUI.update('SEARCH_GO_SET_DEFAULT', 3);
      }
      if (typeof overview.go === 'function') { overview.go('MY'); }
    }
    else if (typeof initAlphashark === 'function') {
      initAlphashark();
    }
  };
  item.appendChild(link);

  var children = Array.prototype.slice.call(menu.children);
  var widgets = null;
  for (var i = 0; i < children.length; i++) {
    var anchor = children[i].querySelector ? children[i].querySelector('a') : null;
    if (anchor && anchor.textContent.trim().indexOf('Widgets') === 0) {
      widgets = children[i];
      break;
    }
  }
  if (widgets) { menu.insertBefore(item, widgets); }
  else { menu.appendChild(item); }
}

function initAlphashark(quizinfo) {
  var info = normalizeAlphasharkQuizInfo(quizinfo);
  var panel = document.getElementById('pan_1_h');
  var panelExists = !!panel;

  if (panelExists && alphashark) {
    if (alphashark.state === 'active' || alphashark.state === 'paused') {
      if (Number(alphashark.quizid) !== Number(info.quizid)) {
        if (!window.confirm('A new quiz has been sent to Alphashark. Abort current quiz?')) {
          return;
        }
        alphashark.destroy();
      }
      else {
        alphashark.focus();
        return;
      }
    }
    else {
      alphashark.setQuizInfo(info);
      return;
    }
  }

  if (!panelExists) {
    if (alphashark) { alphashark.destroy(); }
    if (typeof stopScrollTimer === 'function') { stopScrollTimer(); }
    generatePanel(1, {
      contentClass: 'panelContentDefault',
      title: 'Alphashark',
      minimizeObject: 'content_pan_1_h',
      variant: 'h',
      closeButton: false,
      refreshButton: false,
      floatable: true,
      tooltip: '<p>Type every solution for each alphagram to zap its shark.</p>'
    }, 'leftArea');
  }
  else {
    if (alphashark) { alphashark.destroy(); }
    var content = document.getElementById('content_pan_1_h');
    if (content) { content.innerHTML = ''; }
  }

  if (typeof registerPanelCleanup === 'function') {
    registerPanelCleanup('1_h', function () {
      if (alphashark) { alphashark.destroy(); }
    });
  }

  var game = new Alphashark(info);
  alphashark = game;
  game.generateDOM();
}
