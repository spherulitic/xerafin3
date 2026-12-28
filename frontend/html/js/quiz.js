class QuizList {
  constructor(d) {

  var self = this;
  this.initialized = false;
  //if (d)
  //  d.userid = userid;
  //else
  //  var d = { userid: userid };
  this.data = d;
  this.quizList = [ ];
  if (typeof(d.searchType) === 'undefined' || d.searchType == 'emptyList') {
     this.initialized = true;
  } else {
    fetchWithAuth("getQuizList", {
                  method: "POST",
                  body: JSON.stringify(d) })
    .then(response => {if (!response.ok)
                           { throw new Error(`HTTP ${response.status}` ); }
                          return response.json(); })
    .then(responseData => { this.quizList = responseData;
                            this.initialized = true; })
    .catch(error => {
            console.error("Error fetching getQuizList:", error);
            });
   } // end if emptyList
     } // end constructor

  refreshQuizList(d) {
    var self = this;
    this.initialized = false;
    fetchWithAuth("getQuizList", {
                  method: "POST",
                  body: JSON.stringify(d) })
    .then(response => {if (!response.ok)
                           { throw new Error(`HTTP ${response.status}` ); }
                          return response.json(); })
    .then(responseData => { this.quizList = responseData;
                            this.initialized = true; })
    .catch(error => {
            console.error("Error fetching getQuizList:", error);
            });
  }

  discardBookmark(quizid) {
    var self = this;
    self.initialized = false;
    var d = { quizid: quizid };
    $.ajax({type: "POST",
            data: JSON.stringify(d),
            headers: {"Accept": "application/json", "Authorization": keycloak.token},
            url: "discardBookmark",
            success: function(response, responseStatus) { self.refreshQuizList(self.data); },
            error: function(jqXHR, textStatus, errorThrown) {
                 var msg = "error, status = " + textStatus + " error: " + errorThrown;
                 appendDebugLog(msg); }
          });
    }


  resetQuiz(quizid, action) {
    var self = this;
    self.initialized = false;
    var d = { quiz: quizid,
             action: action}; // action in <resetall, resetwrong>
    $.ajax({type: "POST",
            data: JSON.stringify(d),
            headers: {"Accept": "application/json", "Authorization": keycloak.token},
            url: "resetQuiz",
            success: function(response, responseStatus) {
                                                          self.refreshQuizList(self.data);
                              },
            error: function(jqHXR, textStatus, errorThrown) {
                 var msg = "error, status = " + textStatus + " error: " + errorThrown;
                 appendDebugLog(msg); }
          });
    }

  resetQuizList(query, action) {
    var self = this;
    self.initialized = false;
    var d = Object.assign({}, query, {action: action});
    $.ajax({type: "POST",
            data: JSON.stringify(d),
            headers: {"Accept": "application/json", "Authorization": keycloak.token},
            url: "resetQuizList",
            success: function(response, responseStatus) {
                                                          self.refreshQuizList(self.data);
                              },
            error: function(jqHXR, textStatus, errorThrown) {
                 var msg = "error, status = " + textStatus + " error: " + errorThrown;
                 appendDebugLog(msg); }
          });
    }

  activateQuiz(quizid) {
    this.activateQuizzes([quizid]);
  }

  activateQuizzes(quizidList) {
    typeof this.connectionAttempts!=='undefined' ? this.connectionAttempts = 0 : this.connectionAttempts++;
    if (typeof this.retryActivate!=='undefined'){clearTimeout(this.retryActivate);}
  // takes in an array of quizzes to activate
    let self = this;
    self.initialized = false;
    let d = { quizidList: quizidList };

    fetchWithAuth("activateQuiz", {method: "POST", body: JSON.stringify(d)})
      .then(response => {
              if (!response.ok) {throw new Error(`HTTP ${response.status}`); }
              return response.json(); })
      .then(responseData => {
              this.refreshQuizList(this.data);
              delete this.connectionAttempts;
            })
      .catch(error => { console.error("Error activating quiz: ", error); });
   }

   addQuizToCardbox(quizid, action, after=function(){}, onError=function(){}) {
    const d = {
      'quizid': quizid,
      'action': action
    };
    fetchWithAuth("addQuizToCardbox", { method: "POST", body: JSON.stringify(d) })
      .then(response => {
        if (!response.ok) { throw new Error(`HTTP ${response.status}`); }
        return response.json();
      })
      .then(data => { after(data[0]); })
      .catch(error => {
        console.error("Error adding quiz to cardbox: ", error);
        onError(error);
      });
   }

} // end class

// Bounded backoff while a Quiz waits for newQuiz (or an in-flight getQuestions).
const QUIZ_LOAD_WAIT_INITIAL_MS = 30;
const QUIZ_LOAD_WAIT_MAX_MS = 1000;
const QUIZ_LOAD_WAIT_MAX_ATTEMPTS = 20;

class Quiz {
  constructor(submitStrict=true, isCardbox=true, blankQuiz=false, quizid=-1) {

    var self = this;
    this.initialized = false;
    this.initFailed = false;
    this.initError = null;
    this.quizName = "";
    this.lastQuestion = null;
    this.questions = [ ];
    this.questionsLoaded = 0;
    this.submitStrict = submitStrict;
    this.isCardbox = isCardbox;
    this.quizid = quizid;
    this.blankQuiz = blankQuiz;
    this.hasHTTPError = false;
    this.eof = false;
    this.loadWaitTimer = null;
    this.loadWaitNumQ = 0;
    this.loadWaitAttempts = 0;
    /** AJaX call to get questions **/
    var d = {
  cardbox: localStorage.cardboxCurrent,
  isCardbox: isCardbox,
  quizid: (isCardbox ? -1 : quizid)
    };

    fetchWithAuth("newQuiz", {method:"POST",body:JSON.stringify(d)})
      .then(response => { if (!response.ok) { throw new Error(`HTTP ${response.status}`);}
                          return response.json(); })
      .then(responseData => {
              this.initialized = true;
              this.quizName = responseData.quizName;
              gUpdateCardboxScores(responseData, 0);
              this.initFailed = false;
              this.initError = null;
              this.hasHTTPError = false;
              this.resumePendingLoad();
              })
      .catch(error => {
               console.error("Error initializing newQuiz:", error);
               this.initFailed = true;
               this.initError = error;
               this.hasHTTPError = true;
               this.clearLoadWait();
               if (typeof appendDebugLog === 'function') {
                 appendDebugLog("Quiz Init -> Http Error: " +
                   (error && error.message ? error.message : error));
               }
              });
   }

   setSubmitStrict(val) {
     // does a wrong guess cause the word to be autosubmitted as "wrong" by default?
     this.submitStrict = val; }

  clearLoadWait() {
    if (typeof this.loadWaitTimer !== 'undefined' && this.loadWaitTimer !== null) {
      clearTimeout(this.loadWaitTimer);
    }
    this.loadWaitTimer = null;
    this.loadWaitNumQ = 0;
  }

  resumePendingLoad() {
    if (typeof this.loadWaitTimer !== 'undefined' && this.loadWaitTimer !== null) {
      clearTimeout(this.loadWaitTimer);
      this.loadWaitTimer = null;
    }
    const pendingNumQ = this.loadWaitNumQ || 0;
    this.loadWaitNumQ = 0;
    this.loadWaitAttempts = 0;
    if (pendingNumQ > 0) {
      this.loadQuestions(pendingNumQ);
    }
  }

  retryLoad(code, numQ){
    this.hasHTTPError = true;
    appendDebugLog("Load Quiz -> Http Error Code: "+code);
    if (typeof this.loadErrorTimeout !== 'undefined') {
      clearTimeout(this.loadErrorTimeout);
    }
    this.loadErrorTimeout = setTimeout(Quiz.prototype.loadQuestions.bind(this, numQ),(Number(code) === 0) ? 3000 : 10000);
  }

  loadQuestions(numQ) {
    if (typeof this.loadErrorTimeout !== 'undefined') {
      clearTimeout(this.loadErrorTimeout);
      this.loadErrorTimeout = undefined;
    }
     // cardboxSent: boolean, are we restricting by cardbox?
     // cardboxCurrent: number, which cardbox to select from
    if (!(numQ > 0)) { return; }
    if (this.initFailed) {
      this.clearLoadWait();
      this.hasHTTPError = true;
      return;
    }
    if(this.initialized || this.hasHTTPError) {
        if ((this.loadWaitNumQ || 0) > numQ) { numQ = this.loadWaitNumQ; }
        this.clearLoadWait();
        this.loadWaitAttempts = 0;
        this.initialized = false;  // only one loadQuestions call out at a time
        let d = { numQuestions: numQ,
          quizid: this.quizid,
          isCardbox: this.isCardbox,
          lock: true
        };
        // Read at request time so changing the Questions Due dropdown also
        // changes the mode for the next batch in an active quiz.
        if (getBool(localStorage.cardboxRescheduled)) {
          d.rescheduled = true;
        }
        let requestedCardbox;
        if (this.isCardbox && getBool(localStorage.cardboxSent)) {
          requestedCardbox = localStorage.cardboxCurrent;
          d.cardbox = requestedCardbox;
        }
      fetchWithAuth("getQuestions", {method:"POST",body:JSON.stringify(d)})
        .then(response => {if (!response.ok) {throw new Error(`HTTP ${response.status}`);}
                return response.json(); })
        .then(responseData => {
                this.hasHTTPError = false;
                if(typeof responseData.eof !== 'undefined') {this.eof = responseData.eof;}
                if(this.eof){overview.fetchData();}
                let questionArray = responseData.questions;
                for (let i=0;i<questionArray.length;i++) {
                  this.createQuestion(questionArray[i]);
                }
                if(this.isCardbox && this.questions.length > 0) {
                  let lastCardbox = this.questions[this.questions.length-1].cardbox;
                  if (typeof requestedCardbox === 'undefined') {
                    // default order: keep the indicator in sync, but only if the user
                    // hasn't selected a cardbox while this request was in flight
                    if (!getBool(localStorage.cardboxSent) && Number(localStorage.cardboxCurrent)!==lastCardbox) {
                      localStorage.cardboxCurrent=lastCardbox;
                      if ($('#pan_4').length>0){
                        cardboxHighlightAction(lastCardbox, false);
                        showCardboxStats();
                      }
                    }
                  }
                  else if (Number(requestedCardbox)!==lastCardbox) {
                    // requested cardbox exhausted -> fall back to the default order
                    localStorage.cardboxSent='false';
                    localStorage.cardboxCurrent=lastCardbox;
                    if ($('#pan_4').length>0){
                      cardboxHighlightAction(lastCardbox, false);
                      showCardboxStats();
                    }
                  }
                }
                this.initialized = true;
                this.resumePendingLoad();
              })
        .catch(error => { console.error("Error getting question:", error);
                          this.questionsLoaded = -1;
                          if ((this.loadWaitNumQ || 0) > numQ) { numQ = this.loadWaitNumQ; }
                          this.clearLoadWait();
                          this.retryLoad(400, numQ);
                        });
    }
    else {
      // Waiting for newQuiz initialization: one tracked timer per Quiz, with
      // bounded exponential backoff. Concurrent callers share the wait.
      if (typeof this.loadWaitTimer !== 'undefined' && this.loadWaitTimer !== null) {
        if (numQ > (this.loadWaitNumQ || 0)) { this.loadWaitNumQ = numQ; }
        return;
      }
      const attempts = this.loadWaitAttempts || 0;
      if (attempts >= QUIZ_LOAD_WAIT_MAX_ATTEMPTS) {
        this.initFailed = true;
        this.initError = new Error("Timed out waiting for newQuiz initialization");
        this.hasHTTPError = true;
        return;
      }
      if (numQ > (this.loadWaitNumQ || 0)) { this.loadWaitNumQ = numQ; }
      const delay = Math.min(
        QUIZ_LOAD_WAIT_INITIAL_MS * Math.pow(2, attempts),
        QUIZ_LOAD_WAIT_MAX_MS);
      this.loadWaitAttempts = attempts + 1;
      const self = this;
      this.loadWaitTimer = setTimeout(function() {
        self.loadWaitTimer = null;
        const pendingNumQ = self.loadWaitNumQ;
        self.loadWaitNumQ = 0;
        self.loadQuestions(pendingNumQ);
      }, delay);
    } // end if initialized
  }

  createQuestion(d) {
  // { alpha, answers: [word, word], correct, incorrect, nextScheduled,
  //   cardbox, difficulty, words: { WORD: [ info ], WORD: [ info ] etc } }
    // Ad-hoc questions carry quizid -1 in the response; normal questions use
    // the quiz this object was created for.
    let quizid = (typeof d.quizid === 'undefined') ? this.quizid : d.quizid;
    this.questions.push(new Question(d, this.submitStrict, quizid));
    this.questionsLoaded++;
  }

  loadBlankQuestion(alpha, source) {
    // Fetch a blank (?) drill for `alpha` and make it the current question.
    // The response is ephemeral: quizid -1 and no quiz_user_detail row.
    // Resolves with the new question, or rejects with blankUnavailable set
    // when the server cannot find a qualifying blank. Returns null when the
    // source question changed or was submitted while the request was in flight.
    let self = this;
    let d = { isCardbox: false, alpha: alpha, blank: true };
    return fetchWithAuth("getQuestions", {method:"POST",body:JSON.stringify(d)})
      .then(response => { if (!response.ok) { throw new Error(`HTTP ${response.status}`); }
                         return response.json(); })
      .then(responseData => {
        if (source && (self.questions[0] !== source || source.submitted ||
                       source.wrongGuess ||
                       source.unanswered.length < source.answers.length)) {
          return null;
        }
        if (!responseData.questions || responseData.questions.length === 0) {
          let reason = (responseData.blank && responseData.blank.reason) ||
                       'No blank question is available for these letters.';
          let error = new Error(reason);
          error.blankUnavailable = true;
          throw error;
        }
        let question = new Question(responseData.questions[0], self.submitStrict,
                                    responseData.questions[0].quizid);
        self.questions = [question];
        self.questionsLoaded = 1;
        return question;
      });
  }


   refreshQuestions(quizSize,cardboxSent=false,cardboxCurrent=0) {
     // closes any questions which have been answered and replaces them with new questions from the server
     this.closeAnswered();
     this.loadQuestions(quizSize-this.questions.length);
     return quizSize-this.questions.length;
   }

   closeAnswered() {
     var finished = this.questions.filter(question => question.submitted);
     for(var x=0;x<finished.length;x++)
        this.closeQuestion(finished[x].alpha);
   }

   getNextQuestion() {
         return this.questions[0];
       }

       getQuestionByAlpha(alpha) {
         // if alpha doesn't exist, then return undefined
   return this.questions.filter(q => q.alpha == alpha)[0];
       }

       getQuestionByAnswer(word) {
         // Plain keys match the exact alphagram first. A blank key (AAIINR?)
         // matches any word built from the core plus one letter; overlapping
         // blanks exist, so prefer one that still has this word unanswered.
   var exact = this.getQuestionByAlpha(toAlpha(word));
   if (exact) { return exact; }
   var blanks = this.questions.filter(q => isBlankAlpha(q.alpha) && answerFitsAlpha(word, q.alpha));
   return blanks.filter(q => q.unanswered.indexOf(word) > -1)[0] || blanks[0];
       }

       closeQuestion(alpha) {
         // modifies self.questions in place and returns true if the question was found
   var q = this.getQuestionByAlpha(alpha);
         if (!q) { return false; }
         var i = this.questions.indexOf(q);
   this.questions.splice(i, 1);
   this.questionsLoaded--;
         return true;
  }

  skipQuestion(alpha) {
    this.closeQuestion(alpha);
  }

  stash(alpha) {
  let self = this;
    self.lastQuestion = self.getQuestionByAlpha(alpha);
  }
}

class Question {
  constructor (response, submitStrict, quizid) {
    this.alpha = response.alpha;
    this.displayAlpha = alphaSortMethod(response.alpha, Number(localStorage.gAlphaSortInput));
// for Invaders
    this.x = 0;
    this.y = 0;
    this.width = 0;
    this.height = 0;
    this.timeout = 0;
    this.answers = response.answers;
    this.words = response.words;
    this.cardbox = response.cardbox;
// for toggling -- we need to save this
    this.origCardbox = response.cardbox;
// server-computed: word is in cardbox and due (drives highlight + reschedule)
    this.cardboxEligible = response.cardboxEligible;
    this.nextScheduled = response.nextScheduled;
    this.correct = response.correct;
    this.incorrect = response.incorrect;
// difficulty 4 means "not due in cardbox" which is true if it's not in cardbox at all
    this.difficulty = (typeof response.difficulty === "undefined" ? 4 : response.difficulty);
    this.unanswered = response.answers.slice(0); // this changes so it must be a copy
    this.typedAnswers = new Set(); // words entered correctly (markCorrect doesn't touch)
    this.completedAlphas = []; // concrete alphas whose blank answer group is complete
    this.complete = false;
    this.wrongGuess = false;
    this.firstSubmit = true; // first time submit, increment "questions solved" on the server
    this.submitted = false; // has initial submit been kicked off?
    this.readyToSubmit = true;
    this.submitStrict = submitStrict;
    this.quizid = quizid;
    this.ephemeral = !!response.ephemeral;
    this.hasHTTPError = false;
  }

  submitAnswer(answer) {
    let x;
    // 0 is falsy - wrong answer
    // 1 is truthy - correct
    // 2 - correct but already answered
    // -1 - truthy; wrong alphagram
    // normal function - no promises
    if (!answerFitsAlpha(answer, this.alpha)) {
      return -1;
    }
    else {
      if ((x = this.unanswered.indexOf(answer)) > -1) {
      // new correct answer
        this.unanswered.splice(x, 1);
        this.typedAnswers.add(answer);
        if (isBlankAlpha(this.alpha)) {
          // Concrete alpha groups advance independently once every word in
          // the group has been typed.
          let concrete = toAlpha(answer);
          let group = this.answers.filter(w => toAlpha(w) === concrete);
          if (this.completedAlphas.indexOf(concrete) === -1 &&
              group.every(w => this.typedAnswers.has(w))) {
            this.completedAlphas.push(concrete);
          }
        }
        if (this.unanswered.length == 0) {
          this.complete = true;
          this.autoSubmitQuestion(); // autosubmit when question is complete?
        }
        return 1;
      }
      else {
        if ((x = this.answers.indexOf(answer)) == -1) {
        // completely wrong
          this.wrongGuess = true;
          return 0;
        }
        else { // already answered
          return 2;
        }
      }
    }
  }

  autoSubmitQuestion() {
    if (this.submitStrict && (this.wrongGuess || !this.complete))
      this.markWrong();
    else this.markCorrect();
  }

  // wrappers for submitQuestion()
  // submitQuestion(correct[, setCardbox])

  markCorrect() {
    if (this.readyToSubmit) {
      // the server decides the cardbox action from servedCardbox/cardboxEligible
      this.submitQuestion(true);
    }
    else { setTimeout(this.markCorrect, 30); }
  }

  markWrong() {
    if (this.readyToSubmit) {
      this.submitQuestion(false);
    }
    else {
      setTimeout(this.markWrong, 30);
    }
  }

  moveToCardbox(cardbox) {
    let self = this;
    if (this.readyToSubmit) { this.submitQuestion(true, cardbox); }
    else { setTimeout(function() { self.moveToCardbox(cardbox); } , 30); }
  }

  onFirstSubmit(qAns, correct){
    gCheckMilestones(qAns);
    localStorage.qQCounter = Number(localStorage.qQCounter) + 1;
    localStorage.qQCorrect = Number(localStorage.qQCorrect) + Number(correct);
    if (typeof (this.origCardbox)!=='undefined') {
      correct ? localStorage.qQAlpha = Number(localStorage.qQAlpha)+1 : localStorage.qQAlpha = Number(localStorage.qQAlpha) - this.origCardbox;
    }
  }

  async submitQuestion(correct, setCardbox = null) {
    // if there wasn't a success when data was sent, then the previous submission doesn't count.
    if (this.hasHTTPError){this.submitted = false;}
    if (this.submitErrorTimeout){clearTimeout(this.submitErrorTimeout);}
    this.readyToSubmit = false;
    this.complete = correct;
    let d = {
      question: this.alpha,
      correct: correct,
      quizid: this.quizid,
      servedCardbox: (typeof this.origCardbox === 'undefined' ? null : this.origCardbox),
      cardboxEligible: this.cardboxEligible,
      incrementQ: this.firstSubmit && !this.submitted
    };
    // explicit cardbox target (moveToCardbox); server schedules exactly there
    if (setCardbox !== null) { d.setCardbox = setCardbox; }
    // Only concrete alphagrams whose words were all typed correctly advance;
    // a wrong submission never sends cardbox credit.
    if (correct && isBlankAlpha(this.alpha) && this.completedAlphas.length) {
      d.completedAlphas = this.completedAlphas.slice();
    }

    this.submitted = true;
    fetchWithAuth("submitQuestion", {method:"POST",body:JSON.stringify(d)})
      .then(response => {if(!response.ok) {throw new Error(`HTTP ${response.status}`);}
              return response.json(); })
      .then(responseData => { this.hasHTTPError = false;
              this.processSubmissionResult(responseData, correct);
            })
      .catch (error => { console.error("Submit question failed: ", error);
                const code = error.message.includes('HTTP') ? error.message.split(' ')[1] : 0;
                if (typeof this.onSubmitError === 'function') {
                  this.onSubmitError(code, error, correct);
                }
                this.retrySubmit(code, correct, setCardbox);
              });
   }

processSubmissionResult(response, correct) {
    if (this.firstSubmit) {
        this.onFirstSubmit(response.qAnswered, correct);
    } else {
        this.updateLocalStorage(correct);
    }

    // Alphagram info is meaningless for a blank key, and the panel would offer
    // to add "?" to the cardbox.
    if ($('#pan_5').length !== 0 && !isBlankAlpha(this.alpha)) {
        showAlphaStats(this.alpha);
    }

    this.firstSubmit = false;
    this.lastSubmit = correct;

    // Handle response data. Blank keys are not cardbox entries, so leave
    // their cardbox/due fields untouched (QInfo renders them blank).
    if (!isBlankAlpha(this.alpha)) {
        const auxData = response.aux?.aux || {};
        this.nextScheduled = auxData.nextScheduled ?? -1;
        this.cardbox = auxData.cardbox ?? -1;
    }

    // Update overview if needed. Ad-hoc (blank drill) questions are not part
    // of any quiz or cardbox list, but a completed concrete card can still
    // move in the cardbox and should refresh its summary.
    const isCardbox = (this.quizid === -1) && !this.ephemeral;
    if (overview.data.activeList) {
        if (isCardbox || response.cardboxUpdated) {
            overview.fetchCardboxSummary();
        }
        if (!isCardbox && !this.ephemeral) {
            overview.updateOverview();
        }
    }

    gUpdateCardboxScores(response);
    this.readyToSubmit = true;
    if (typeof this.onSubmitSuccess === 'function') {
        this.onSubmitSuccess(correct);
    }
}

updateLocalStorage(correct) {
    const qQCorrect = Number(localStorage.qQCorrect || 0);
    const qQAlpha = Number(localStorage.qQAlpha || 0);
    const origCardbox = Number(this.origCardbox || 0);

    if (!this.lastSubmit && correct) {
        // Wrong last time, correct this time
        localStorage.qQCorrect = qQCorrect + 1;
        if (this.origCardbox !== undefined) {
            localStorage.qQAlpha = qQAlpha + origCardbox + 1;
        }
    } else if (this.lastSubmit && !correct) {
        // Correct last time, wrong this time
        localStorage.qQCorrect = qQCorrect - 1;
        if (this.origCardbox !== undefined) {
            localStorage.qQAlpha = qQAlpha - origCardbox - 1;
        }
    }
}

retrySubmit(code, correct, setCardbox) {
    this.hasHTTPError = true;
    appendDebugLog(`Question Submit -> Http Error Code: ${code}`);

    const delay = Number(code) === 0 ? 1000 : 10000;
    this.submitErrorTimeout = setTimeout(
        () => this.submitQuestion(correct, setCardbox),
        delay
    );
}

  addToCardbox(onAdded) {
    let d = {question: this.alpha };
    return fetchWithAuth("addQuestionToCardbox", {method:"POST",body:JSON.stringify(d)})
      .then(response => {if(!response.ok){throw new Error(`HTTP ${response.status}`);}
              return response.json(); })
      .then(responseData => {
              if (responseData.status === "success" && typeof onAdded === "function") {
                onAdded(responseData); }
            })
      .catch(error => {console.error("Error adding to Cardbox:", error);});
  }
} // end class definition
