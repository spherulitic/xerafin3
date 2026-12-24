AnswerArea.prototype = {
  constructor: AnswerArea,
  setButtonText: function(leftButton, rightButton) {
   $('#leftButton').html(leftButton);
   $('#rightButton').html(rightButton);
  },

  _tabLinks: function() {
    var list = document.getElementById('invTabs');
    if (!list) { return []; }
    return Array.prototype.slice.call(list.querySelectorAll('a[data-toggle="tab"]'));
  },

  _tabTargetId: function(link) {
    var href = link && link.getAttribute ? link.getAttribute('href') : '';
    return (href && href.charAt(0) === '#') ? href.slice(1) : '';
  },

  _initTabs: function() {
    var list = document.getElementById('invTabs');
    if (!list) { return; }
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', 'Answer review');
    var self = this;
    var links = this._tabLinks();
    for (var i = 0; i < links.length; i++) {
      (function(link) {
        var target = self._tabTargetId(link);
        if (!target) { return; }
        if (!link.id) { link.id = target + 'TabLink'; }
        link.setAttribute('role', 'tab');
        link.setAttribute('aria-controls', target);
        if (!link.hasAttribute('tabindex')) { link.setAttribute('tabindex', '-1'); }
        link.addEventListener('keydown', function(event) {
          self._onTabKeydown(event, link);
        });
        link.addEventListener('click', function() {
          self.showTab(self._tabTargetId(link));
        });
        if (typeof $ === 'function') {
          $(link).on('shown.bs.tab', function() {
            self._syncTabs(self._tabTargetId(link));
          });
        }
        var pane = document.getElementById(target);
        if (pane) {
          pane.setAttribute('role', 'tabpanel');
          pane.setAttribute('aria-labelledby', link.id);
          pane.setAttribute('tabindex', '0');
        }
      })(links[i]);
    }
    this._syncTabs();
  },

  _syncTabs: function(activeTarget) {
    var links = this._tabLinks();
    if (!links.length) { return; }
    if (!activeTarget) {
      for (var j = 0; j < links.length; j++) {
        var li = links[j].parentNode;
        if (li && li.classList && li.classList.contains('active')) {
          activeTarget = this._tabTargetId(links[j]);
          break;
        }
      }
    }
    if (!activeTarget) { activeTarget = this._tabTargetId(links[0]); }
    for (var i = 0; i < links.length; i++) {
      var link = links[i];
      var target = this._tabTargetId(link);
      var selected = target === activeTarget;
      link.setAttribute('aria-selected', selected ? 'true' : 'false');
      link.setAttribute('tabindex', selected ? '0' : '-1');
      var pane = document.getElementById(target);
      if (pane) { pane.setAttribute('aria-hidden', selected ? 'false' : 'true'); }
    }
  },

  showTab: function(tabId) {
    if (!tabId) { return; }
    if (typeof $ === 'function') {
      var link = document.querySelector('#invTabs a[href="#' + tabId + '"]');
      if (link) { $(link).tab('show'); }
      else { $('.nav-pills a[href="#' + tabId + '"]').tab('show'); }
    }
    this._syncTabs(tabId);
  },

  _onTabKeydown: function(event, link) {
    if (!event) { return; }
    var key = event.key;
    var activate = key === 'Enter' || key === ' ' || key === 'Spacebar';
    var navigate = key === 'ArrowRight' || key === 'ArrowDown' ||
                   key === 'ArrowLeft' || key === 'ArrowUp' ||
                   key === 'Home' || key === 'End';
    if (!activate && !navigate) { return; }
    var links = this._tabLinks();
    var index = links.indexOf(link);
    if (index === -1) { return; }
    var next = link;
    if (key === 'ArrowRight' || key === 'ArrowDown') {
      next = links[(index + 1) % links.length];
    }
    else if (key === 'ArrowLeft' || key === 'ArrowUp') {
      next = links[(index - 1 + links.length) % links.length];
    }
    else if (key === 'Home') { next = links[0]; }
    else if (key === 'End') { next = links[links.length - 1]; }
    event.preventDefault();
    this.showTab(this._tabTargetId(next));
    if (next && typeof next.focus === 'function') { next.focus(); }
  },

  setupWord: function(question) {

  // Ids contain the alphagram, and a blank key's "?" is invalid in a CSS
  // selector, so every lookup for these ids goes through getElementById.
  if(!document.getElementById('invWords'+question.alpha)) { // don't create duplicate DOM element for alphas on refresh
  gCreateElemArray([
     ['a','div','invAlphaDiv','invAlphaDiv'+question.alpha,'invCurDiv',''],
     ['a1','table','wordTable','invWords'+question.alpha,'a',''],
     ['a2','div','wordTableWrong','invWordsWrong'+question.alpha,'a','']
  ]);
        // Grey means "not in cardbox, click to add"; blue means "added".
        // Blank questions never enter the cardbox, so they get no affordance.
        if (cardboxAddable(question)) {
          var alphaDiv = document.getElementById('invAlphaDiv'+question.alpha);
          $(alphaDiv).addClass("steelRowedInv");
          alphaDiv.title = "Click to add to cardbox";
          alphaDiv.onclick = function() {
            question.addToCardbox(function() {
              $(alphaDiv).removeClass("steelRowedInv");
              $(alphaDiv).addClass("blueRowed");
              alphaDiv.title = "Added to cardbox";
              alphaDiv.onclick = null;
            });
          };
        }
  $(document.getElementById('invAlphaDiv'+question.alpha)).css('visibility','hidden');
     }
     },  // end setupWord

  recordWrongAnswer: function(question, answer) {
    if (!question || !question.alpha || !answer) { return; }
    var alpha = question.alpha;
    var wrong = document.getElementById('invWordsWrong' + alpha);
    var alphaDiv = document.getElementById('invAlphaDiv' + alpha);
    if (!wrong || !alphaDiv) { return; }
    $(wrong).append(" " + answer);
    $(wrong).css('visibility','visible');
    if (question.unanswered && question.unanswered.length > 0) {
      $('#invCurDiv').prepend($(alphaDiv));
    }
    var par = $(alphaDiv).parent().attr("id");
    this.showTab(par);
  },

  submitAnswer: function() {

  var answer = $('#answerBox').val().toUpperCase().trim();
  var q = this.parent.q;
  var status;
  $('#answerBox').val("");
  var questionAnswered = q.getQuestionByAnswer(answer);
  if ( questionAnswered ) {
    // attempted to answer a real question
    this.lastAnswered = questionAnswered;
    var result = questionAnswered.submitAnswer(answer);
    switch(result) {
      case 0: // wrong answer
        $('#answerBox').toggleClass('flashWrong',200).delay(100).toggleClass('flashWrong',200);
        this.recordWrongAnswer(questionAnswered, answer);
        status = "wrong";
      break;
      case 1: // correct answer
        status = this.displayWord(questionAnswered, [answer], 'CURRENT');
//  $('#answerBox').toggleClass('slothFlashCorrect',200).delay(100).toggleClass('slothFlashCorrect',200);
      break;
      case 2:  // already guessed
        $('#answerBox').toggleClass('flashDuplicate',200).delay(100).toggleClass('flashDuplicate',200);
        status = "duplicate"
      break;
    } // end switch

  } else { // no alphagram matches what was entered
    $('#answerBox').toggleClass('flashTypo',200).delay(100).toggleClass('flashTypo',200);
    status = "typo";
  }
  return status;
  }, // end submitAnswer

  displayWord: function(question, words, state) {
    var status;
    var self = this;
    var data = new Array();
    var table = document.getElementById("invWords"+question.alpha);
    $(table).empty();
    if (question.unanswered.length==0){state='SOLVED';}
    var tabState;
    switch(state) {
      case 'CURRENT':
        tabState = 'invCurDiv';
  data = question.answers.filter(function(w) {return question.unanswered.indexOf(w) == -1;}); // data is array of answered words only
  data = data.sort();
  this.showTab('invCurDiv');
      status = "correct";
  break;
      case 'SOLVED':
        tabState = 'invSolvedDiv';
         if (question.quizid > -1 && question.cardboxEligible) {
           // if updating cardbox in non-cardbox quiz (server-decided flag)
           $(document.getElementById("invWords"+question.alpha)).addClass('highlightRow'); }
         data = question.answers.sort();
        this.showTab('invSolvedDiv');
        status = "solved";
  break;
      case 'WRONG':
        tabState = 'invMissedDiv';
  data = words.sort();
  this.showTab('invMissedDiv');
  status = "wrong";
  break;
     } // end switch
     $(document.getElementById("invAlphaDiv"+question.alpha)).prependTo($("#"+tabState));
     $(document.getElementById("invAlphaDiv"+question.alpha)).css('visibility', 'visible');
     for (var x=0;x<data.length;x++) {
       var datas = getTableLineData(data[x], eval("question.words."+data[x]), question.alpha);
       var row = table.insertRow(-1);
       var cells = [ ];
       var cellClassList = [" wordTableLeftHook", " wordTableInnerLeft", " wordTableWord", " wordTableInnerRight", " wordTableLexiconSymbol", " wordTableRightHook", " wordTableDefinition"];
       for(var i=0;i<cellClassList.length;i++) {
         cells[i] = row.insertCell(i);
   cells[i].className += cellClassList[i];
   cells[i].innerHTML = datas[i];
       }
     } // end for x
     clearTimeout(this.clearAnswersTimer);
     this.clearAnswersTimer = setTimeout(function() { self.showTab('invCurDiv'); }, 3000);
   return status;
  }, // end displayWord

  addDOM: function(domParent) {

    gCreateElemArray([
      ['a2', 'div', 'invAnswerBoxRow', 'answerBoxRow', domParent, ''],
      ['a2a', 'div', 'invButtonBoxPause', 'buttonBox1', 'a2', ''],
      ['a2a1', 'button', 'btn btn-default invButton', 'leftButton', 'a2a', ''],
      ['a2b', 'div', 'invAnswerBoxField', 'answerBoxField', 'a2', ''],
      ['a2b1', 'input', 'quizAnswerBox invAnswerBox', 'answerBox', 'a2b', ''],
      ['a2c', 'div', 'invButtonBoxReset', 'buttonBox2', 'a2', ''],
      ['a2c1', 'button', 'btn btn-default invButton', 'rightButton', 'a2c', ''],
      ['a3','ul','nav nav-pills well sm-well metalBTwo nav-justified invTabs','invTabs',domParent,''],
      ['a3a','li','active','invCurTab','a3','<a data-toggle="tab" href="#invCurDiv">Current</a>'],
      ['a3b','li','','invSolvedTab','a3','<a data-toggle="tab" href="#invSolvedDiv">Solved</a>'],
      ['a3c','li','','invMissedTab','a3','<a data-toggle="tab" href="#invMissedDiv">Missed</a>'],
      ['a4','div','tab-content well well-sm quizContent pre-scrollable invWordDiv','invWordDiv',domParent,''],
      ['a4a','div','tab-pane fade in active','invCurDiv','a4',''],
      ['a4b','div','tab-pane fade','invSolvedDiv','a4',''],
      ['a4c','div','tab-pane fade','invMissedDiv','a4','']
   ]);
   this._initTabs();

  } // end addDOM
} // end AnswerArea prototype

function AnswerArea(parentObj) {
  this.parent = parentObj;
  this.clearAnswersTimer = -1;
  this.lastAnswered = {};

  } // end AnswerArea constructor
