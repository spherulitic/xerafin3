'''Xerafin cardbox module

# DIFFICULTY column in QUESTIONS table being used for status
# -1 : Immediately available to be sent by getQuestions()
# 0 : Unlocked
# 1 : Locked by Karatasi
# 2 : In the backlog
# 3 : Locked
# 4 : In the future, not eligible to be completed now
# 5 : Rescheduled (normal queue gated by cleared_until; Rescheduled mode bypasses)
# 6 : Rescheduled and locked while being quizzed (unlocks back to 5 at newQuiz)
'''

import json
from logging.config import dictConfig
from functools import lru_cache
import urllib
import time
import random
import os
import shutil
import sys
import sqlite3 as lite
import requests
import jwt
from flask import jsonify, request, send_file, g
import xerafinUtil.xerafinUtil as xu
from studyOrder import studyOrder
from cardbox import app

class LexiconUnavailable(Exception):
  '''Raised when the lexicon service cannot answer a required lookup.'''

def _lexicon_unavailable_response(where, error):
  '''Log a degraded lexicon dependency and return a clean 503 response.

     Rolls back any in-progress cardbox writes before returning so a failed
     lookup cannot commit partial scheduling changes.'''
  app.logger.warning(f'{where}: lexicon unavailable: {error}')
  if hasattr(g, 'con') and g.con:
    g.con.rollback()
  return jsonify({'error': 'lexicon unavailable'}), 503

# Debug timing helpers for slow queries
_QUERY_TIMING_LOG = []
_MAX_TIMING_ENTRIES = 100

def _log_query(query_name, duration, query_info=""):
    """Log a query timing entry. Only logs queries taking > 0.1s."""
    if duration < 0.1:
        return
    entry = {
        "query": query_name,
        "duration_ms": round(duration * 1000, 1),
        "info": query_info,
        "user": g.get('uuid', 'unknown')[:8],
        "time": time.strftime('%H:%M:%S')
    }
    _QUERY_TIMING_LOG.append(entry)
    if len(_QUERY_TIMING_LOG) > _MAX_TIMING_ENTRIES:
        _QUERY_TIMING_LOG.pop(0)
    if duration > 0.5:
        app.logger.warning(
            f"⏱ SLOW QUERY: {query_name} | {entry['duration_ms']}ms | "
            f"{query_info} | user: {entry['user']}"
        )

def _time_query(query_name, query_info=""):
    """Context manager to time a block of code. Usage: with _time_query('name'): ..."""
    class _QueryTimer:
        def __enter__(self2):
            self2.start = time.time()
            return self2
        def __exit__(self2, *args):
            duration = time.time() - self2.start
            _log_query(query_name, duration, query_info)
    return _QueryTimer()

dictConfig({
    'version': 1,
    'formatters': {'default': {
        'format': '[%(asctime)s] %(levelname)s in %(module)s: %(message)s',
    }},
    'handlers': {'wsgi': {
        'class': 'logging.StreamHandler',
        'stream': 'ext://flask.logging.wsgi_errors_stream',
        'formatter': 'default'
    }},
    'root': {
        'level': 'INFO',
        'handlers': ['wsgi']
    }
})

@lru_cache(maxsize=1)
def get_public_key():
    public_key_url = 'http://keycloak:8080/realms/Xerafin'
    with urllib.request.urlopen(public_key_url) as r:
        public_key = json.loads(r.read())['public_key']
        return f'''-----BEGIN PUBLIC KEY-----
{public_key}
-----END PUBLIC KEY-----'''

MAX_NEW_WORD_CARDBOX = 12

def _clampNewWordCardbox(value):
  '''Coerce a new-word starting cardbox pref to an int in 0..12.'''
  if isinstance(value, (list, tuple)):
    value = value[0] if value else 0
  try:
    value = int(value)
  except (TypeError, ValueError):
    return 0
  return max(0, min(MAX_NEW_WORD_CARDBOX, value))

# Schedule data: cardbox x is rescheduled for a time [min_days, max_days]
# between min_days and min_days+max_days days in the future
# Version 2 uses the same schedule as version 0 (difference is in wrong() behavior)
SCHEDULES = {
    0: [ [.5,.8], [3,2], [5,4], [11,6], [16,10], [27,14], [50,20], [80,30],
         [130,40], [300,60], [430,100], [430,100], [430,100] ],
    1: [ [.2,.3], [1,1], [3,3], [7,7], [14,14], [30,30], [60,45],
         [120,90], [240,120], [430,100], [430,100], [430,100], [430,100] ],
    3: [ [0.5,1], [1,2], [2,6], [6,8], [12,10], [19,12], [27,18],
         [40,28], [62,32], [86,48], [120,70], [170,80], [215,150] ],
}

def getSchedule(version):
  '''Return the schedule list for the given version.
     Version 2 uses the same schedule as version 0.'''
  if version == 2:
    return SCHEDULES[0]
  return SCHEDULES.get(version, SCHEDULES[0])

def getLookaheadDays(cardbox, version):
  '''How many days ahead of schedule a word in this cardbox can be quizzed.
     Returns max(cardbox, 20% of the minimum interval) days.
     Cardboxes above 12 use the same schedule as cardbox 12.'''
  sched = getSchedule(version)
  cb = min(cardbox, len(sched) - 1)
  min_days = sched[cb][0]
  return max(cardbox, int(min_days * 0.2))

def _cardbox_groups():
  ''' Partition every possible cardbox by its lookahead window, derived from
      the schedule alone (no table scan). getLookaheadDays is non-decreasing
      in cardbox and clamps at len(sched)-1, so the highest window is
      `cardbox >= k` and covers every cardbox above it.
      Returns [(lookahead_days, sql_clause, params)]. '''
  groups = {}
  for cb in range(0, 13):
    groups.setdefault(getLookaheadDays(cb, g.schedVersion), []).append(cb)
  result = []
  top = max(groups)
  for lookahead, cbs in sorted(groups.items()):
    if lookahead == top:
      result.append((lookahead, f"cardbox >= {min(cbs)}", ()))
    else:
      ph = ','.join('?' * len(cbs))
      result.append((lookahead, f"cardbox in ({ph})", tuple(cbs)))
  return result

def _effective_difficulty(difficulty, cardbox, next_scheduled, now):
  ''' Effective difficulty for a cardbox row: applies the lookahead window to
      the time-derived states (0/4/50) so callers see the same value a fresh
      futureSweep would have produced. Action-derived states pass through. '''
  # Difficulty 6 is an internal lock on a rescheduled word; report it as 5 so
  # clients never need to know about the transient state.
  if difficulty == 6:
    return 5
  if difficulty in (0, 4, 50) and cardbox is not None and next_scheduled is not None:
    if next_scheduled > now + getLookaheadDays(cardbox, g.schedVersion) * 86400:
      return 4
    return 0
  return difficulty

def _lookahead_seconds_case():
  ''' SQL CASE mapping cardbox to its lookahead window in seconds. Cardboxes
      beyond the schedule (>= 13) clamp to the highest window. '''
  top = getLookaheadDays(12, g.schedVersion) * 86400
  parts = " ".join(f"WHEN {cb} THEN {getLookaheadDays(cb, g.schedVersion) * 86400}"
                   for cb in range(0, 13))
  return f"CASE cardbox {parts} ELSE {top} END"

def _looks_corrupt(err_msg):
  ''' True when a sqlite error means the file itself is not a usable database
      (as opposed to "database is locked" or other transient errors, which must
      never trigger recovery). '''
  return any(token in err_msg for token in ('not a database', 'malformed', 'disk image', 'encrypted'))

def _open_cardbox_database():
  ''' Open the user's cardbox and make sure it is usable.

      A corrupt/unreadable cardbox file (e.g. a garbage file installed by an old
      upload bug) would otherwise 401 every request for that user. Detect the
      corrupt case, move the file aside, and re-create a fresh empty cardbox so
      the user is never locked out. '''
  def _connect():
    con = lite.connect(getDBFile())
    # WAL allows readers to run concurrently with a writer and makes commits
    # cheaper (single sequential append + fsync to the -wal file).
    # synchronous=NORMAL is crash-safe in WAL mode; busy_timeout keeps a second
    # writer from failing immediately with "database is locked".
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA busy_timeout=5000")
    con.execute("PRAGMA synchronous=NORMAL")
    cur = con.cursor()
    if not _ensureCardboxSchema(con, create_if_missing=True):
      raise RuntimeError("cardbox database could not be initialized")
    return con, cur

  try:
    g.con, g.cur = _connect()
  except lite.DatabaseError as e:
    if not _looks_corrupt(str(e)):
      raise
    dbFile = getDBFile()
    backup = f"{dbFile}.corrupt-{int(time.time())}"
    try:
      if hasattr(g, 'con') and g.con:
        try:
          g.con.close()
        except Exception:
          pass
      shutil.move(dbFile, backup)
      for suffix in ('-wal', '-shm'):
        sidecar = dbFile + suffix
        if os.path.exists(sidecar):
          os.remove(sidecar)
    except OSError:
      app.logger.error(f"Unable to recover corrupt cardbox for {g.uuid}: could not move {dbFile} aside")
      raise
    app.logger.warning(
      f"Recovered corrupt cardbox for {g.uuid}: moved {dbFile} to {backup} and created a fresh empty cardbox")
    g.con, g.cur = _connect()
    g.con.commit()

@app.route('/health', methods=['GET'])
def health():
  return jsonify({'status': 'ok'})

@app.before_request
def get_user():
  # Skip verification for public routes
  if request.endpoint in ['health']:
    return

  try:
    public_key = get_public_key()
    raw_token = request.headers.get("Authorization")
    if not raw_token:
      return jsonify({'error': 'Authorization header missing'}), 401
    if raw_token.startswith('Bearer '):
      raw_token = raw_token[7:]

    auth_token = jwt.decode(raw_token, public_key, audience="x-client", algorithms=['RS256'])
    g.uuid = auth_token["sub"]
    g.name = auth_token.get("name", "Unknown")

    cardboxPrefs = auth_token.get('cardboxPrefs', { })
    g.closet = cardboxPrefs.get('closet', 10)
    g.reschedHrs = cardboxPrefs.get('reschedHrs', 24)
    g.cb0max = cardboxPrefs.get('cb0max', 500)
    g.newWordsAtOnce = cardboxPrefs.get('newWordsAtOnce', 10)
    g.schedVersion = cardboxPrefs.get('schedVersion', 0)
    g.newWordCardbox = _clampNewWordCardbox(
      cardboxPrefs.get('newWordCardbox', 0))

    # headers to send to other services
    g.headers = {"Accept": "application/json", "Authorization": raw_token}

    _open_cardbox_database()
    # Debug for slow queries
    g.start_time = time.time()

    return None

  except jwt.ExpiredSignatureError:
    return jsonify({'error': 'Token has expired'}), 401
  except jwt.InvalidTokenError as e:
    return jsonify({'error': f'Invalid token: {str(e)}'}), 401
  except KeyError as e:
    return jsonify({'error': f'Missing required token field: {str(e)}'}), 401
  except urllib.error.URLError as e:
    return jsonify({'error': f'Cannot reach authentication service: {str(e)}'}), 503
  except Exception as e:
    return jsonify({'error': f'Authentication failed: {str(e)}'}), 401

@app.teardown_request
def close_sqlite(exception=None):
  '''Close the cursor to the cardbox database'''
  # In a crash, g.con might not have been set up correctly
  if hasattr(g, 'con') and g.con:
    if exception is None:
      g.con.commit()
    else:
      g.con.rollback()
    g.con.close()

  if hasattr(g, 'start_time'):
    duration = time.time() - g.start_time

    if duration > 1.0:
      app.logger.warning(
            f"⚠️ SLOW REQUEST: {request.method} {request.path} | "
            f"JSON: {request.get_json(silent=True)} | "
            f"duration: {duration:.3f}s | "
            f"user: {g.get('uuid', 'unknown')}"
      )

@app.route("/", methods=['GET', 'POST'])
def default():
  '''A default service to test the container is up'''
  return "Xerafin Cardbox Service"

@app.route("/getCardboxScore", methods=['GET', 'POST'])
def getCardboxScoreView():
  ''' Returns the current cardbox score '''
  result = {"score": getCardboxScore()}
  return jsonify(result)

@app.route("/getAuxInfo", methods=['POST'])
def getAuxInfoView():
  ''' Endpoint for non-cardbox quiz questions to retrieve
      info about the question from cardbox
  '''
  result = { }
  params = request.get_json(force=True) # returns dict
  result = getAuxInfo(params.get("alpha"))
  return jsonify(result)

@app.route('/getAuxInfoBatch', methods=['POST'])
def getAuxInfoBatch():
  ''' Endpoint to get auxInfo for a list of alphas
  '''
  result = { }
  params = request.get_json(force=True, silent=True)
  alphalist = params.get("alphalist", [ ])
  for alpha in alphalist:
    result[alpha] = getAuxInfo(alpha)
  return jsonify(result)

@app.route('/correct', methods=['POST'])
def correctView():
  ''' Takes in an alphagram and schedules in the given cardbox.
      If no cardbox is given it will schedule in current cardbox + 1
      Returns aux info and new cardbox score '''
  params = request.get_json(force=True) # returns dict
  alpha = params.get("alpha")
  cardbox = params.get("cardbox")
  return jsonify(correct(alpha, cardbox))

def correct(alpha, cardbox=None):
  ''' Takes in an alphagram and schedules in the given cardbox.
      If no cardbox is given it will schedule in current cardbox + 1
      Returns aux info and new cardbox score '''
  result = {"status": "success"}
  if alpha is None:
    result["status"] = "Missing alphagram"
  else:
    now = int(time.time())
    if cardbox is None:
      g.cur.execute("select cardbox from questions where question=?", (alpha,))
      currentCardbox = g.cur.fetchone()[0]
      cardbox = (currentCardbox or 0) + 1
    g.cur.execute("update questions set cardbox = ?, " +
      "next_scheduled = ?, " +
      "correct=correct+1, streak=streak+1, last_correct = ?, difficulty=4 " +
      "where question = ?", (cardbox, getNext(cardbox), now, alpha))
  result["auxInfo"] = getAuxInfo(alpha)
  result["score"] = getCardboxScore()
  return result

@app.route('/wrong', methods=['POST'])
def wrongView():
  params = request.get_json(force=True) # returns dict
  alpha = params.get("alpha")
  return jsonify(wrong(alpha))

def wrong(alpha):
  ''' Takes in an alphagram marked wrong and moves it based on scheduling.
      Returns aux info and new cardbox score '''
  result = { }
  try:
    if g.schedVersion in (1, 2, 3):
      g.cur.execute("select cardbox from questions where question=?", (alpha,))
      currentCardbox = g.cur.fetchone()[0] or -1
    else:
      currentCardbox = -1
    stmt = ("update questions set cardbox = ?, next_scheduled = ?, " +
          "incorrect = incorrect+1, streak=0, difficulty=4 where question = ?")
    if currentCardbox < 8:
      g.cur.execute(stmt, (0, getNext(0), alpha))
    else:
      g.cur.execute(stmt, (2, getNext(2), alpha))

  except Exception as e:
    app.logger.error(f'Failed marking question wrong for {alpha}: {str(e)}')
    raise

  result["auxInfo"] = getAuxInfo(alpha)
  result["score"] = getCardboxScore()
  return result

@app.route("/getQuestions", methods=['GET', 'POST'])
def getQuestions():

  result = {"questions": [ ] }

  params = request.get_json(force=True) # returns dict
  numQuestions = params.get("numQuestions", 1)
  # An absent cardbox means "default ordering"; an explicit 0 means "give me
  # cardbox 0 first". They used to be indistinguishable.
  cardbox_requested = "cardbox" in params
  cardbox = int(params.get("cardbox", 0))
  rescheduled = bool(params.get("rescheduled", False))
  lock = params.get("lock", False)

  # Optional targeted unlock for prefetched questions that were never played.
  releaseAlphas = params.get("releaseAlphas", [])
  if isinstance(releaseAlphas, list):
    seen = set()
    for alpha in releaseAlphas:
      if not isinstance(alpha, str) or not alpha or alpha in seen:
        continue
      seen.add(alpha)
      checkOut(alpha, False)

  numQuestions = int(numQuestions)
  if numQuestions <= 0:
    result["eof"] = False
    return jsonify(result)

  # getQuestionsFromCardbox returns something like { "ALPHAGRAM": [WORD, WORD, WORD] }
  # FYI - the None here is to filter on question length, which is currently disabled
  try:
    questions = getQuestionsFromCardbox(numQuestions, cardbox, None,
                                        cardbox_requested, rescheduled)
  except xu.DownstreamError:
    raise
  except LexiconUnavailable as e:
    return _lexicon_unavailable_response('getQuestions', e)

  # Cardbox cannot be exhausted: it tops itself up from the study order, so
  # eof is always False here. Exhaustion (eof) is a non-cardbox concept only.
  result["eof"] = False

  lex_service = 'http://lexicon:5000'
  all_words = {word for answers in questions.values() for word in answers}
  words_batch = {"words": list(all_words)}
  word_info_batch = { }
  dots_batch = { }

  try:
    # batch the calls to lexicon
    with _time_query('getQuestions.lexicon.getWordsInfo', f'num_words={len(all_words)}'):
      response = requests.post(f'{lex_service}/getWordsInfo',
                               headers=g.headers,
                               json=words_batch,
                               timeout=10)
    xu.check401(response)
    if response.status_code == 200:
      word_info_batch = response.json()
    else:
      app.logger.error(f"Word info batch failed: {response.status_code}")
      word_info_batch = {word: {} for word in all_words}
  except xu.DownstreamError:
    raise
  except Exception as e:
    app.logger.error(f"Error getting word info: {str(e)}")
    word_info_batch = {word: {} for word in all_words}

  # TODO: combine these into one call on the lexicon side
  try:
    with _time_query('getQuestions.lexicon.getDotsBatch', f'num_words={len(all_words)}'):
      response = requests.post(f'{lex_service}/getDotsBatch',
                               headers=g.headers,
                               json=words_batch,
                               timeout=10)
    xu.check401(response)
    if response.status_code == 200:
      dots_batch = response.json()
    else:
      app.logger.error(f"Dots batch failed: {response.status_code}")
      dots_batch = {word: {} for word in all_words}
  except xu.DownstreamError:
    raise
  except Exception as e:
    app.logger.error(f"Error getting dots: {str(e)}")
    dots_batch = {word: {} for word in all_words}

  # Track words that come back without usable word info so we can log one
  # summary per request instead of crashing (see the tuple build below).
  missing_info_count = 0
  missing_info_sample = [ ]

  for alpha in questions.keys():

    template = { "alpha": alpha, "answers": questions[alpha], "words": {} }
    auxInfo = getAuxInfo(alpha)["aux"]
    template["correct"] = auxInfo.get("correct")
    template["incorrect"] = auxInfo.get("incorrect")
    template["nextScheduled"] = auxInfo.get("nextScheduled")
    template["cardbox"] = auxInfo.get("cardbox")
    template["difficulty"] = auxInfo.get("difficulty")
    # Server-decided highlight/eligibility flag: word is in the cardbox and due
    template["cardboxEligible"] = (auxInfo.get("cardbox") is not None
                                   and auxInfo.get("difficulty") != 4)
    if lock:
      checkOut(alpha, True)
    for word in template["answers"]:
      word_info = word_info_batch.get(word, {})
      dots = dots_batch.get(word, [])

      if 'front_hooks' not in word_info or 'back_hooks' not in word_info or 'definition' not in word_info:
        missing_info_count += 1
        if len(missing_info_sample) < 5:
          missing_info_sample.append(word)
#     [ front hooks, back hooks, definition, [dots], lexicon symbols ]
#     A word can lack word info when its Mongo doc is partial/legacy or when the
#     lexicon batch fell back to empty dicts. Default the fields to strings (the
#     frontend .match()es the definition) so one bad word can't 500 the request.
      template["words"][word] = [ word_info.get("front_hooks", ""), word_info.get("back_hooks", ""),
                      word_info.get("definition") or "", dots, word_info.get("lexicon_symbols")]
    result["questions"].append(template)

  if missing_info_count:
    app.logger.warning(
      f"getQuestions: {missing_info_count} answer word(s) had no usable word info from lexicon "
      f"(e.g. {', '.join(missing_info_sample)}); serving with empty hooks/definition. user={g.uuid}")
  return jsonify(result)

@app.route("/newQuiz", methods=["GET", "POST"])
def newQuiz():
  '''Resets the difficulty parameter in cardbox to prepare for a new quiz:
     - puts backlog words in the backlog
     - marks future words as either doable or undoable
     NOTE this is only accessible from other services. Not exposed through nginx rev proxy
  '''
  result = {"result": "success"}
  now = int(time.time())
  dbClean()
  closetSweep()
  futureSweep()
  g.cur.execute("select * from cleared_until")
  clearedUntil = g.cur.fetchone()[0]
  g.cur.execute("update questions set difficulty = -1 where difficulty = 0 and next_scheduled < ?", (max(now, clearedUntil),))
  # Return the score here so callers (quiz/newQuiz) don't need a second
  # round trip to /getCardboxScore while this request still holds the DB open.
  result["score"] = getCardboxScore()
  return jsonify(result)


@app.route("/getCardboxStats", methods=["GET", "POST"])
def getCardboxStats():
  result = { }
  error = {"status": "success"}

  params = request.get_json(force=True) # returns dict

  due = params.get("due", False)
  coverage = params.get("coverage", False)
  overview = params.get("overview", False)
  earliest = params.get("earliest", False)

  now = int(time.time())
  DAY = 3600 * 24 # length of a day in seconds

  if earliest:
    earliestDueDate = getEarliestDueDate()
    result["earliestDueDate"] = earliestDueDate

  if overview:
    dueNow = getCurrentDue(True) # summarize=True to get total w/ no cardbox breakout
    totalCards = getTotal()
    result["totalCards"] = totalCards
    result["totalDue"] = dueNow["total"]

  if due:
    dueNow = getCurrentDue()
    overdue = getDueInRange(0, now)
    dueToday = getDueInRange(now, now+DAY)
    dueThisWeek = getDueInRange(now, now+(DAY*7))
    dueByCardbox = {"dueNow": dueNow, "overdue": overdue, "dueToday": dueToday,
                    "dueThisWeek": dueThisWeek, "rescheduled": getRescheduledByCardbox()}
    totalCards = getTotalByCardbox()
    result["totalCards"] = totalCards
    result["score"] = getCardboxScore()
    result["queueLength"] = getNextAddedCount()
    result["clearedUntil"] = getClearedUntil()
    result["totalDue"] = sum(dueNow.values())
    result["dueByCardbox"] = dueByCardbox

  if coverage:
  ## get these values from the lexicon service (issue #51)
    allLenFreq = {2: 93, 3: 883, 4: 3503, 5: 8710, 6: 17142, 7: 27660, 8: 36693,
                  9: 39572, 10: 35637, 11: 28398, 12: 20775, 13: 14304, 14: 9373,
                  15: 5919}
     # probably from prefs service -- issue #52
#    lexicon = getLexicon(userid)
    result["coverage"] = { }
    totalCards = getTotalByLength()
    for box in totalCards:
      result["coverage"][box] = {"cardbox": totalCards[box], "total": allLenFreq[box]}
      pct = (float(totalCards[box])/float(allLenFreq[box])) * 100.0
      result["coverage"][box]["percent"] = format(pct, '.2f')

  return jsonify([result, error])

@app.route('/uploadNewWordList', methods=['POST'])
def uploadNewWordList():
  ''' Takes in a text file containing alphagrams. Adds the alphagrams to the
       user's next_added table. '''

  file = request.files.get('uploadFile')
  alphaSet = set()
  if file is not None:
    file.seek(0)
    for bLine in file:
      line = bLine.decode('utf-8')
      for word in line.split():
        alpha = ''.join(sorted(word.upper()))
        alphaSet.add(alpha)

  url = 'http://lexicon:5000/returnValidAlphas'
  resp = xu.check401(requests.post(url, headers=g.headers, json={'alphas': list(alphaSet)}))
  validAlphas = resp.json()

  insertIntoNextAdded(validAlphas)

  result = {"added": validAlphas}
  return jsonify(result)

@app.route('/uploadCardbox', methods=['POST'])
def uploadCardbox():
  ''' Replaces a user's cardbox with the uploaded sqlite database '''

  file = request.files.get('cardbox')
  if file is None:
    return jsonify({"status": "Invalid Cardbox"})

  filename = getTempFile()
  file.save(filename)
  # Validate and normalize the uploaded cardbox BEFORE replacing the live one.
  # An uploaded empty file (0 bytes, or a sqlite db with no tables) means
  # "start fresh": build a proper initialized empty cardbox out of it. Anything
  # else must be an openable sqlite db carrying the questions table the app
  # uses; Zyzzyva exports only have that table, and any missing aux tables,
  # indexes, and seed rows are created here so the installed file is ready.
  con = lite.connect(filename)
  try:
    try:
      cur = con.execute("select count(*) from sqlite_master where type='table'")
      empty = cur.fetchone()[0] == 0
    except lite.DatabaseError:
      empty = False
    valid = _ensureCardboxSchema(con, create_if_missing=empty)
    con.commit()
  finally:
    con.close()
  if not valid:
    return jsonify({"status": "Invalid Cardbox"})

  # Flush any WAL data into the live .db before replacing the file, so a stale
  # -wal file can't be replayed onto the newly uploaded cardbox.
  g.con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
  shutil.move(filename, getDBFile())
  # The old connection now points at a replaced (unlinked) file. Close it and
  # reopen against the new cardbox so reset_start_score() below reports the
  # uploaded cardbox's score rather than the old one's.
  g.con.close()
  g.con = lite.connect(getDBFile())
  g.con.execute("PRAGMA journal_mode=WAL")
  g.con.execute("PRAGMA busy_timeout=5000")
  g.con.execute("PRAGMA synchronous=NORMAL")
  g.cur = g.con.cursor()

  result = {"status": "success"}
  reset_start_score()

  return jsonify(result)

@app.route('/initCardbox', methods=['GET', 'POST'])
def initCardbox():
  ''' runs checkCardboxDatabase on user login to ensure we have one '''
  result = {"status": checkCardboxDatabase()}
  return jsonify(result)

@app.route('/downloadCardbox', methods=['GET', 'POST'])
def downloadCardbox():
  ''' Presents the user's cardbox for download '''
  # Flush committed WAL data into the main .db so the raw file served includes
  # everything the user has committed, not just what's been checkpointed so far.
  g.con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
  filename = getDBFile()
  return send_file(filename, as_attachment=True, download_name="cardbox.db")

@app.route('/shameList', methods=['POST'])
def shameList():
  ''' The List of Shame: Takes in a list of alphagrams.
        Any alphagrams in cardbox are marked wrong.
        Any alphagrams not in cardbox are queued to be added, unless
        addToCardbox is set, in which case they go straight to cardbox 0. '''
  params = request.get_json(force=True) # returns dict
  questions = params.get('questions', [ ])
  addToCardbox = params.get('addToCardbox', False)
  url = 'http://lexicon:5000/returnValidAlphas'
  resp = xu.check401(requests.post(url, headers=g.headers, json={'alphas': questions}))
  validAlphas = resp.json()

  alphasToAdd = [ ]
  for alpha in validAlphas:

    if isInCardbox(alpha):
      wrong(alpha)
    elif addToCardbox:
      _add_word(alpha)
    else:
      alphasToAdd.append(alpha)

  if not addToCardbox:
    insertIntoNextAdded(alphasToAdd)
# let's deal with this later
#  return jsonify(getCardboxStats())
  return jsonify({"status": "success"})

@app.route('/triumphList', methods=['POST'])
def triumphList():
  ''' The List of Triumph: Takes in a list of alphagrams.
        Any alphagrams in cardbox with difficulty != 4 are marked correct.
        Any alphagrams not in cardbox are ignored. '''
  params = request.get_json(force=True) # returns dict
  questions = params.get('questions', [ ])
  url = 'http://lexicon:5000/returnValidAlphas'
  resp = xu.check401(requests.post(url, headers=g.headers, json={'alphas': questions}))
  validAlphas = resp.json()

  for alpha in validAlphas:
    if not isInCardbox(alpha):
      continue
    # Check if eligible: skip words that are still in the future (beyond their
    # lookahead window), which is what a fresh sweep would flag difficulty 4.
    g.cur.execute("select difficulty, cardbox, next_scheduled "
                  "from questions where question=?", (alpha,))
    row = g.cur.fetchone()
    if row is None:
      continue
    if _effective_difficulty(row[0], row[1], row[2], int(time.time())) == 4:
      continue
    correct(alpha)

  return jsonify({"status": "success"})

@app.route('/rescheduleOverdue', methods=['POST'])
def rescheduleOverdueView():
  ''' Reschedules overdue words so they are distributed evenly in the future.
      Takes optional minCardbox (default 0) and maxCardbox (default all).
      Required: wordsPerDay - how many overdue words should come due per day.
      All rescheduled words get difficulty = 5. '''
  params = request.get_json(force=True)
  try:
    words_per_day = int(params.get("wordsPerDay"))
  except (TypeError, ValueError):
    return jsonify({"error": "wordsPerDay must be a positive integer"}), 400
  if words_per_day < 1:
    return jsonify({"error": "wordsPerDay must be a positive integer"}), 400
  try:
    min_cb = int(params.get("minCardbox", 0))
    max_raw = params.get("maxCardbox")
    max_cb = None if max_raw in (None, "") else int(max_raw)
  except (TypeError, ValueError):
    return jsonify({"error": "minCardbox and maxCardbox must be integers"}), 400
  if max_cb is not None and max_cb < min_cb:
    return jsonify({"error": "maxCardbox must be at least minCardbox"}), 400
  count = rescheduleOverdue(words_per_day, min_cb, max_cb)
  return jsonify({"rescheduled": count})

@app.route('/addQuestionToCardbox', methods=['POST'])
def addQuestionToCardbox():
  ''' Add one alphagram to the user's starting cardbox, if it's valid. '''
  params = request.get_json(force=True) #returns dict
  question = params.get('question', [ ])
  result = { }
  startCardbox = _clampNewWordCardbox(getattr(g, 'newWordCardbox', 0))

  try:
    answers = getAnagrams(question)
  except xu.DownstreamError:
    raise
  except LexiconUnavailable as e:
    return _lexicon_unavailable_response('addQuestionToCardbox', e)

  if len(answers) > 0: # getAnagrams returns a list of words
    added = _add_word(question)
    # Preserve the legacy pref-0 scheduling (box 0, not immediately due). A
    # word newly started above box 0 stays immediately due in that box.
    if not added or startCardbox == 0:
      wrong(question)
    result["question"] = question
    result["status"] = "success"
  else:
    result["status"] = "invalid alphagram"

  return jsonify(result)

@app.route('/addManyToCardbox', methods=['POST'])
def addManyToCardbox():
  ''' Bulk-add alphagrams to the cardbox. Takes a list of alphas plus an
      optional list of correctAlphas. Newly added alphagrams that are in
      correctAlphas are scheduled into cardbox 1; the rest go to cardbox 0.
      Alphagrams already in the cardbox are skipped. Returns the number of
      alphagrams newly added. '''
  params = request.get_json(force=True)
  alphas = params.get('alphas', [ ])
  correctAlphas = set(params.get('correctAlphas', [ ]))
  addCount = 0
  for alpha in alphas:
    if _add_word(alpha):
      addCount = addCount + 1
      if alpha in correctAlphas:
        correct(alpha, 1)
      else:
        wrong(alpha)
  return jsonify({"numAdded": addCount})

@app.route('/getNextBingo', methods=['GET', 'POST'])
def getNextBingo():
  '''return the next word 7 letters or longer that's due'''
  params = request.get_json(force=True) # returns dict
  cardbox_requested = 'cardbox' in params
  try:
    cardbox = int(params.get('cardbox', 0))
  except (ValueError, TypeError):
    cardbox = 0

  result = { }
  result["alpha"] = _get_bingo_from_cardbox(cardbox, cardbox_requested)
  checkOut(result["alpha"], True)

  return jsonify({"result": result, "error": {"status": "success"}})

# Library functions

def rescheduleOverdue(words_per_day, min_cb=0, max_cb=None):
  ''' Reschedule overdue words distributed evenly across future days.

      Finds questions where next_scheduled < now within the given cardbox
      range (inclusive). Assigns new next_scheduled values so that N words
      (words_per_day) come due each day, starting from now. Words are
      ordered by their current next_scheduled (oldest first) so the most
      overdue stays most urgent. All rescheduled words get difficulty = 5.

      Returns the number of words rescheduled. '''
  now = int(time.time())
  DAY = 86400  # seconds in a day

  # Build the cardbox filter
  cb_conditions = []
  cb_params = []
  cb_conditions.append("cardbox >= ?")
  cb_params.append(min_cb)
  if max_cb is not None:
    cb_conditions.append("cardbox <= ?")
    cb_params.append(max_cb)
  cb_clause = " AND ".join(cb_conditions)

  # Fetch overdue questions ordered by next_scheduled (oldest first)
  g.cur.execute(
    f"SELECT question, next_scheduled FROM questions "
    f"WHERE next_scheduled < ? AND {cb_clause} "
    f"ORDER BY next_scheduled ASC",
    (now, *cb_params))
  rows = g.cur.fetchall()

  if not rows:
    return 0

  questions = [row[0] for row in rows]
  total = len(questions)

  # Assign new times: N words per day, evenly distributed with intra-day jitter
  now_float = float(now)
  updates = []
  for idx, question in enumerate(questions):
    day_index = idx // words_per_day
    position_in_day = idx % words_per_day  # 0..words_per_day-1
    # Divide the day into N equal slots and pick the midpoint of slot,
    # then add a random jitter up to +/- half a slot width
    slot_width = DAY / words_per_day
    base_offset = position_in_day * slot_width + slot_width / 2
    jitter = random.uniform(-slot_width / 2, slot_width / 2)
    offset_seconds = day_index * DAY + base_offset + jitter
    offset_seconds = max(0, offset_seconds)  # clamp to non-negative
    new_time = int(now_float + offset_seconds)
    updates.append((new_time, question))

  # Apply all updates
  g.cur.executemany(
    "UPDATE questions SET next_scheduled = ?, difficulty = 5 WHERE question = ?",
    updates)

  return total


def getEarliestDueDate():
  ''' Returns the earliest date a cardbox question is due.
      If this date is in the future, return cleared_until instead
  '''
  now = int(time.time())
  mns = None
  # Compute "due" from next_scheduled + lookahead window (no sweep), which is
  # what a fresh sweep + min() would have returned.
  for lookahead, clause, cparams in _cardbox_groups():
    threshold = now + lookahead * 86400
    g.cur.execute(f"""select min(next_scheduled) from questions
                      where {clause} and next_scheduled > 0
                      and (difficulty not in (0, -1, 4, 50)
                           or next_scheduled <= ?)""", (*cparams, threshold))
    group_min = g.cur.fetchone()[0]
    if group_min is not None and (mns is None or group_min < mns):
      mns = group_min
  try:
    if mns > now:
      command = "select * from cleared_until"
      g.cur.execute(command)
      result = g.cur.fetchone()[0]
    else:
      result = mns
  except TypeError: # questions is empty, mns is None
    result = now
  return result


def getCardboxScore():

  g.cur.execute("select sum(cardbox) from questions where next_scheduled is not null")
  score = g.cur.fetchone()[0]
  if score is None:
    result = 0
  else:
    result = score
  return result

def getCurrentDue (summarize=False):
  '''
  Returns a dict: {cardbox: numberDue, cardbox: numberDue, etc }
  '''
  now = int(time.time())
  result = { }
  g.cur.execute("select * from cleared_until")
  clearedUntil = max(g.cur.fetchone()[0], now)
  # "Due" is computed from next_scheduled against the cardbox lookahead window
  # instead of the materialized difficulty=4 flag (no sweep). This reproduces
  # exactly what a fresh futureSweep followed by the old count returned.
  for lookahead, clause, cparams in _cardbox_groups():
    threshold = now + lookahead * 86400
    if summarize:
      g.cur.execute(f"""select count(*) from questions
                        where {clause} and next_scheduled < ?
                        and (difficulty not in (0, -1, 4, 50)
                             or next_scheduled <= ?)""",
                    (*cparams, clearedUntil, threshold))
      result["total"] = result.get("total", 0) + g.cur.fetchone()[0]
    else:
      g.cur.execute(f"""select cardbox, count(*) from questions
                        where {clause} and next_scheduled < ?
                        and (difficulty not in (0, -1, 4, 50)
                             or next_scheduled <= ?)
                        group by cardbox""", (*cparams, clearedUntil, threshold))
      for row in g.cur.fetchall():
        result[row[0]] = row[1]
  return result

def getDueInRange(start, end):
  '''
  Returns a dict: {cardbox: numberDue, cardbox: numberDue, etc }
  start and end are integers - unix epoch time
  '''
  result = { }
  g.cur.execute("""select cardbox, count(*) from questions
                 where next_scheduled between ? and ? and cardbox is not null
                 group by cardbox""", (start, end))
  for row in g.cur.fetchall():
    result[row[0]] = row[1]
  return result

def getTotal():
  '''
  Returns an integer, number of cards in all cardboxes
  '''
  command = "select count(*) from questions where next_scheduled is not null"
  g.cur.execute(command)
  result = g.cur.fetchone()[0]
  return result

def getTotalByCardbox():
  '''
  Returns a dict: {cardbox: numberDue, cardbox: numberDue, etc }
  '''
  result = { }
  command = """select cardbox, count(*) from questions
               where next_scheduled is not null group by cardbox"""
  g.cur.execute(command)
  for row in g.cur.fetchall():
    result[row[0]] = row[1]
  return result

def getRescheduledByCardbox():
  ''' Returns a dict: {cardbox: count of rescheduled questions}

      Includes difficulty 6 (rescheduled and currently locked in a quiz) so the
      Rescheduled count does not drop while those words are being answered.
  '''
  result = { }
  command = """select cardbox, count(*) from questions
               where difficulty in (5, 6) and cardbox is not null
               group by cardbox"""
  g.cur.execute(command)
  for row in g.cur.fetchall():
    result[row[0]] = row[1]
  return result

def getNextAddedCount():
  ''' Returns number of items in next_added
  '''
  g.cur.execute("select count(*) from next_added")
  return g.cur.fetchone()[0]

def getClearedUntil():
  ''' Returns the effective cleared_until cutoff. Values in the past are
      clamped to now so the UI never reports that the cardbox is cleared
      until a date that has already passed. '''
  now = int(time.time())
  g.cur.execute("select timeStamp from cleared_until")
  row = g.cur.fetchone()
  return max(row[0], now) if row and row[0] is not None else now

def getTotalByLength():

  ''' Returns a dict with {length: total, length: total}
        describing total words in cardbox broken out by length
  '''
  result = { }
  command = """select length(question), count(*) from questions
               where next_scheduled is not null group by length(question)"""
  g.cur.execute(command)
  for row in g.cur.fetchall():
    result[row[0]] = row[1]
  return result


def futureSweep():
  """
  Sets things to difficulty 4 which are in the future but are in a cardbox too
  low to be quizzed now. Only moves difficulty 0 and -1 -> 4.
  Note difficulty 2 and 4 are exclusive.
  Only run from newQuiz: normalizes eligibility across the whole cardbox at
  session start. The read path computes eligibility lazily instead of
  sweeping, so this no longer runs on getQuestions/getCardboxStats.
  """
  t_start = time.time()
  now = int(time.time())
  # Preserve legacy behavior: the old blanket reset also cleared 4/50 on rows
  # with no cardbox, and the per-cardbox sweep never re-marked them.
  g.cur.execute("update questions set difficulty = 0 " +
                "where cardbox is null and difficulty in (4, 50)")
  # Apply the per-cardbox lookahead window directly in the WHERE clause (the
  # same CASE the read path uses) instead of looping an UPDATE pair over every
  # lookahead group. Equivalent to the old per-group loop, but collapses ~2
  # statements per group into one un-sweep and one sweep, and (unlike a blind
  # reset) only writes rows whose state actually changes.
  lookahead = _lookahead_seconds_case()
  # un-sweep: future-flagged words that have come back into their window
  g.cur.execute("update questions set difficulty = 0 where cardbox is not null "
                f"and difficulty in (4, 50) and next_scheduled <= ? + ({lookahead})", (now,))
  # sweep: eligible words that are now past their lookahead window
  g.cur.execute("update questions set difficulty = 4 where cardbox is not null "
                f"and difficulty in (0, -1, 50) and next_scheduled > ? + ({lookahead})", (now,))
  g.con.commit()
  duration = time.time() - t_start
  if duration > 1.0:
    app.logger.warning(
      f"⚠️ SLOW futureSweep: {duration:.3f}s | "
      f"user: {g.get('uuid', 'unknown')}")

def dbClean():
  ''' Make sure the database is in a good state.
      - No overlap between questions and next_added
      - Nothing with a difficult that's not in cardbox
  '''

  # Correlated EXISTS instead of IN (subquery): next_added is small, so this
  # probes questions through its unique index instead of materializing every
  # scheduled question. Same result, no large transient scan.
  g.cur.execute('''delete from next_added where exists
                (select 1 from questions where questions.question = next_added.question
                 and questions.next_scheduled is not null)''')
  g.cur.execute("update questions set difficulty = null where cardbox is null")


def closetSweep():
  ''' Puts backlog items in backlog status
      Note this will unlock anything locked with difficulty 3, and return
      locked rescheduled words (difficulty 6) to rescheduled (5).

      On a large cardbox the old blanket reset (`difficulty not in (1,5)`)
      rewrote ~every row to 0, and the following futureSweep + newQuiz release
      step immediately moved almost all of them back (-1 rows were re-released,
      4 rows re-swept). This version computes the same final state while only
      writing rows that actually change:

      - locked rescheduled (6) rows are returned to 5 before the other resets;
      - backlog (2) and locked (3) rows below the closet are reset to 0;
      - future (4/50) rows below the closet are left for futureSweep, which
        owns the lookahead window (in-window -> 0, out-of-window -> 4). Only a
        future row with no next_scheduled (which futureSweep can't evaluate) is
        reset here, matching the legacy result;
      - already open (0) or locked (1/5) rows are left alone;
      - released (-1) rows below the closet are left at -1 only when the release
        step would put them straight back at -1, i.e. `next_scheduled` is before
        `max(now, cleared_until)`. A -1 row with `next_scheduled` at/after that
        cutoff - or with no next_scheduled at all, which the release step can
        never release - is reset to 0 exactly as the legacy code left it.
  '''

  now = int(time.time())
  g.cur.execute("select * from cleared_until")
  clearedUntil = max(g.cur.fetchone()[0], now)
  g.cur.execute("update questions set difficulty = 5 where difficulty = 6")
  g.cur.execute("update questions set difficulty = 0 where " +
    "cardbox < ? and (difficulty in (2, 3) " +
    "or (difficulty in (4, 50) and next_scheduled is null) " +
    "or (difficulty = -1 and (next_scheduled is null or next_scheduled >= ?)))",
    (g.closet, clearedUntil))
  g.cur.execute("update questions set difficulty = 2 " +
    "where cardbox >= ? and difficulty not in (1, 5, 2) and next_scheduled < ?", (g.closet, now))


#def getLexicon(userid):
#  ''' Returns lexicon and version for this user
#  '''
#  lexicon = "csw"
#  with xs.getMysqlCon().cursor() as con:
#    command = "select version from user_lexicon_master where userid = %s and lower(lexicon) = %s"
#    con.execute(command, (userid, lexicon))
#    version = con.fetchone()[0]
#  return f"{lexicon}{version}"

def getQuestionsFromCardbox (numNeeded, cardbox, questionLength=None, cardbox_requested=True, rescheduled=False) : # pylint: disable=unused-argument
  """
  Returns a dict with a quiz of numNeeded questions in the format
    { "Alphagram" -> [ Word, Word, Word ] }
  Note questionLength is currently unused but is reserved for future functionality
  """
  # pylint: disable=too-many-arguments,too-many-locals
  quiz = {}

  if rescheduled:
    # Rescheduled mode: only difficulty 5 rows, regardless of next_scheduled.
    # A requested cardbox is served first; otherwise start at the lowest
    # cardbox. Other boxes fill the quiz if there are not enough in the first.
    if cardbox_requested:
      orderClause = ("order by case cardbox when ? then -1 else cardbox end, "
                     "next_scheduled, question limit ?")
      queryParams = (cardbox, numNeeded)
    else:
      orderClause = "order by cardbox, next_scheduled, question limit ?"
      queryParams = (numNeeded,)
    getCardsQry = ("select question from questions " +
      "where difficulty = 5 and cardbox is not null " +
      "and next_scheduled is not null " + orderClause)
    with _time_query('getQuestionsFromCardbox.query',
                     f'cardbox={cardbox}, numNeeded={numNeeded}, rescheduled=True'):
      g.cur.execute(getCardsQry, queryParams)
      result = g.cur.fetchall()
    if result:
      allQuestions = [x[0] for x in result]
      _attach_anagrams(quiz, allQuestions)
      return quiz
    # Empty rescheduled queue: fall through to the normal queue logic below.

  # Cardbox doesn't filter, it only prioritizes one cardbox over others.
  # If you specifically ask for a cardbox in the backlog, ignore backlogging.
  if cardbox >= g.closet:
    diffToGet = (-1, 2, 5)
    dFormat = "?,?,?"
  else:
    diffToGet = (-1, 5)
    dFormat = "?,?"

  # Difficulty 5 rows are only normally available through cleared_until. Beyond
  # that they are reachable through the Rescheduled mode instead.
  now = int(time.time())
  g.cur.execute("select * from cleared_until")
  cleared_until = max(g.cur.fetchone()[0], now)

  # An explicit cardbox is served first, which is how working ahead in a chosen
  # box works. With no cardbox requested, use the default queue order: lowest
  # cardbox first, then earliest next_scheduled within each cardbox.
  if cardbox_requested:
    orderClause = ("order by case cardbox when ? then -1 else cardbox end, "
                   "next_scheduled, question limit ?")
    queryParams = diffToGet + (cleared_until, cardbox, numNeeded)
  else:
    orderClause = "order by cardbox, next_scheduled, question limit ?"
    queryParams = diffToGet + (cleared_until, numNeeded)

  with _time_query('getQuestionsFromCardbox.query', f'cardbox={cardbox}, numNeeded={numNeeded}'):
    getCardsQry = ("select question from questions " +
      f"where difficulty in ({dFormat}) and next_scheduled is not null " +
      "and (difficulty != 5 or next_scheduled <= ?) " +
      orderClause)
    g.cur.execute(getCardsQry, queryParams)
    result = g.cur.fetchall()
    if len(result) < numNeeded:
      makeWordsAvailable(numNeeded-len(result))
      g.cur.execute(getCardsQry, queryParams)
      result = g.cur.fetchall()
  allQuestions = [x[0] for x in result]
  _attach_anagrams(quiz, allQuestions)
  return quiz

def makeWordsAvailable(words_needed) :
  """
  Sets words with difficulty = -1 to be used by getQuestions
  Used by getQuestionsFromCardbox
  """
  now = int(time.time())
  with _time_query('makeWordsAvailable.max_cardbox'):
    g.cur.execute("select max(cardbox) from questions")
  max_cardbox = g.cur.fetchone()[0] or 0
  if max_cardbox >= 10:
    max_cardbox = 30

  # only give new words when we clear reschedHrs in the future
  new_words_nlt = now + (3600*g.reschedHrs)
  max_work_ahead = max(now + (max_cardbox*3600*24), new_words_nlt+60)
  with _time_query('makeWordsAvailable.cleared_until'):
    g.cur.execute("select * from cleared_until")
  cleared_until = max(g.cur.fetchone()[0], now)
  with _time_query('makeWordsAvailable.new_words_at'):
    g.cur.execute("select * from new_words_at")
  # if we previously gave new words for a certain (absolute) time period
  # do not give new words for that time period again
  new_words_at = max(g.cur.fetchone()[0], new_words_nlt)
  seconds_per_backlog = 360 # 10 backlog words per hour working ahead
  try:
    seconds_per_new_word = 3600 / g.newWordsAtOnce # similarly
  except ZeroDivisionError:
    seconds_per_new_word = 100000

  with _time_query('makeWordsAvailable.backlog_size'):
    g.cur.execute("select count(*) from questions where difficulty = 2")
  backlog_size = g.cur.fetchone()[0] or 0
  with _time_query('makeWordsAvailable.cb0_count'):
    g.cur.execute("select count(*) from questions where cardbox = 0")
  cb0_available = g.cb0max - (g.cur.fetchone()[0] or 0)

  def earliest_eligible(bounded):
    ''' Earliest word eligible to be quizzed now: difficulty 0/4/50 within its
        lookahead window. If bounded, restricted to next_scheduled <
        cleared_until. Returns (question, next_scheduled) or (None, None). '''
    best = (None, None)
    for lookahead, clause, cparams in _cardbox_groups():
      threshold = now + lookahead * 86400
      if bounded:
        g.cur.execute(f"""select question, next_scheduled from questions
                          where {clause} and difficulty in (0, 4, 50)
                            and next_scheduled < ? and next_scheduled <= ?
                          order by next_scheduled asc limit 1""",
                      (*cparams, cleared_until, threshold))
      else:
        g.cur.execute(f"""select question, next_scheduled from questions
                          where {clause} and difficulty in (0, 4, 50)
                            and next_scheduled <= ?
                          order by next_scheduled asc limit 1""",
                      (*cparams, threshold))
      row = g.cur.fetchone()
      if row and (best[1] is None or row[1] < best[1]):
        best = row
    return best

  for i in range(0,words_needed):
    row = earliest_eligible(True)
    if row[0]:
      g.cur.execute("UPDATE questions SET difficulty = -1 WHERE question = ?", (row[0],))
      continue
    if backlog_size > i:
      if cleared_until <= new_words_at or cb0_available < 1:
        g.cur.execute("""UPDATE questions SET difficulty = -1
                     WHERE difficulty = 2
                     ORDER BY cardbox, next_scheduled LIMIT 1
                      """)
        cleared_until = cleared_until + seconds_per_backlog
      else: # there is backlog, but it's time for a new word
        addWords(1)
        cb0_available = cb0_available - 1
        new_words_at = new_words_at + seconds_per_new_word
    else: # no backlog
      row = earliest_eligible(False)
      min_eligible = row[1] or 0
      if min_eligible == 0: # the emergency situation
        addWords(1)
      elif min_eligible < new_words_at or cb0_available < 1:
        g.cur.execute("UPDATE questions SET difficulty = -1 WHERE question = ?", (row[0],))
        cleared_until = min_eligible
      else:
        addWords(1)
        cb0_available = cb0_available - 1
        new_words_at = new_words_at + seconds_per_new_word
  g.cur.execute("UPDATE cleared_until SET timeStamp = ?", (cleared_until,))
  g.cur.execute("UPDATE new_words_at SET timeStamp = ?", (new_words_at,))

def _add_word (alpha) :

  '''
  Add one word to the cardbox - assumed to be valid.
  Starts in the user's newWordCardbox pref (default 0) and is due immediately.
  A nonzero start uses difficulty 5 (rescheduled-style) so closetSweep and
  futureSweep leave it alone and it is served regardless of the closet.
  '''
  now = int(time.time())
  startCardbox = _clampNewWordCardbox(getattr(g, 'newWordCardbox', 0))
  difficulty = -1 if startCardbox == 0 else 5
  g.cur.execute("select count(*) from questions where question = ?", (alpha,))
  qCount = g.cur.fetchone()[0]
  if qCount == 0:
    command = ("insert into questions (question, correct, incorrect, streak, " +
      "last_correct, difficulty, cardbox, next_scheduled) " +
      "values (?, 0, 0, 0, 0, ?, ?, ?)")
    g.cur.execute(command, (alpha, difficulty, startCardbox, now))
  return qCount == 0

def addWords (numWords) :
  ''' Pull words from next_added and study_order and send each
        to _add_word (which puts it in the cardbox)
  '''

  if numWords == 0:
    return
# We assume everything in next_added and study_order is valid

  dbClean()
  nextAddedCount = getNextAddedCount()
  g.cur.execute("select question from next_added order by timeStamp limit ?", (numWords,))
  result = g.cur.fetchall()
  if result is not None:
    wordsToAdd = [x[0] for x in result]
    for word in wordsToAdd:
      _add_word(word)
  if numWords > nextAddedCount:
    studyOrderAlphas = _get_from_study_order(numWords-nextAddedCount)
    for alpha in studyOrderAlphas:
      _add_word(alpha)
  dbClean()
  return

def _get_from_study_order (numNeeded, getBingo=False):
  ''' Returns the next numNeeded alphagrams from study order. Excludes questions
        already in cardbox or in next_added
  '''
  result = [ ]
  if numNeeded < 1:
    return result
  # union all for speed, since we're turning this into a set
  g.cur.execute("select question from questions where next_scheduled is not null " +
              "union all select question from next_added")
  allQuestions = {x[0] for x in g.cur.fetchall()}
  if getBingo:
    unusedStudyOrder = [x for x in studyOrder.data if x not in allQuestions and len(x) >= 7]
  else:
    unusedStudyOrder = [x for x in studyOrder.data if x not in allQuestions]
  result = unusedStudyOrder[:numNeeded]
  return result

def _post_lexicon(path, payload, timeout=10):
  '''POST JSON to lexicon and return the parsed response body.

     Preserves 401 propagation via DownstreamError; any other failure raises
     LexiconUnavailable so callers can return a clean JSON error.'''
  url = f'http://lexicon:5000{path}'
  try:
    response = xu.check401(requests.post(
      url, headers=g.headers, json=payload, timeout=timeout))
  except xu.DownstreamError:
    raise
  except requests.RequestException as e:
    raise LexiconUnavailable(f'{path}: {e}') from e
  if response.status_code != 200:
    raise LexiconUnavailable(f'{path} returned {response.status_code}')
  try:
    return response.json()
  except ValueError as e:
    raise LexiconUnavailable(f'{path} returned invalid JSON') from e

def getAnagrams(alpha):
  ''' Query the lexicon service to get valid words for an alphagram
      Should return a list of words ['baa', 'aba']'''
  data = _post_lexicon('/getAnagrams', {'alpha': alpha})
  if not isinstance(data, list):
    raise LexiconUnavailable('/getAnagrams returned unexpected JSON')
  return data

def getManyAnagrams(alphas):
  '''Fetch {alpha: [words]} for the given alphagrams in one lexicon call.'''
  if not alphas:
    return { }
  data = _post_lexicon('/getManyAnagrams', {'alphagrams': list(alphas)})
  if not isinstance(data, dict):
    raise LexiconUnavailable('/getManyAnagrams returned unexpected JSON')
  return data

def _attach_anagrams(quiz, alphas):
  '''Populate quiz[alpha] from one batched lexicon lookup.'''
  if not alphas:
    return
  answers = getManyAnagrams(alphas)
  for alpha in alphas:
    words = answers.get(alpha, [ ])
    if not isinstance(words, list):
      raise LexiconUnavailable(
        f'/getManyAnagrams returned non-list for {alpha}')
    quiz[alpha] = words

def getAuxInfo (alpha):
  '''
  Returns dict: {"alpha": alpha,
                 "aux": {"cardbox": x, "nextScheduled": x, "correct": x,
                            incorrect: x, difficulty: x }
                }
  '''
  auxInfo = {"alpha": alpha}
  with _time_query('getAuxInfo', f'alpha={alpha}'):
    g.cur.execute('select cardbox, next_scheduled, correct, incorrect, difficulty '
                'from questions where question = ? '
                'and next_scheduled is not null', (alpha,))
    result = g.cur.fetchone()
  if result:
    # Report the effective difficulty: eligibility is derived from
    # next_scheduled against the cardbox lookahead window instead of the
    # possibly-stale materialized flag. Action-derived states pass through.
    difficulty = _effective_difficulty(result[4], result[0], result[1], int(time.time()))
    auxInfo["aux"] = {"cardbox": result[0], "nextScheduled": result[1],
      "correct": result[2], "incorrect": result[3], "difficulty": difficulty }
  else:
    auxInfo["aux"] = { }
  return auxInfo

def checkOut (alpha, lock) :
  """
  if LOCK is true, rescheduled questions (5/6) become 6; everything else 3.
  if LOCK is false, 6 returns to 5 and 3 returns to 0; other states unchanged.
  locks are cleared by closetSweep() and newQuiz()
  """
  if lock:
    g.cur.execute("update questions set difficulty = case " +
      "when difficulty in (5, 6) then 6 else 3 end where question = ?", (alpha,))
  else:
    g.cur.execute("update questions set difficulty = case " +
      "when difficulty = 6 then 5 when difficulty = 3 then 0 " +
      "else difficulty end where question = ?", (alpha,))

def _get_bingo_from_cardbox(cardbox=0, cardbox_requested=True):
    """
    Returns a list of alphagrams that are due, length 7 or greater
    Uses the authenticated user's database connection via g.cur
    """
    try:
        # Use the existing cursor from g (already connected to user's DB)
        cur = g.cur

        # An explicit cardbox is served first (working ahead in that box). With
        # no cardbox requested, order by cardbox, then next_scheduled.
        now = int(time.time())
        cur.execute("select * from cleared_until")
        cleared_until = max(cur.fetchone()[0], now)
        if cardbox_requested:
            orderClause = ("ORDER BY CASE cardbox WHEN ? THEN -2 "
                           "ELSE difficulty END, cardbox, next_scheduled, question")
            queryParams = (cleared_until, now, cardbox)
        else:
            orderClause = "ORDER BY cardbox, next_scheduled, question"
            queryParams = (cleared_until, now)

        # First query: get due questions from cardbox. Difficulty 5 is only
        # available through cleared_until; the Rescheduled view is the way to
        # work ahead on it.
        with _time_query('get_bingo.cardbox', f'cardbox={cardbox}'):
            cur.execute(f"""
                SELECT question FROM questions
                WHERE cardbox IS NOT NULL
                AND length(question) >= 7
                AND (difficulty IN (-1, 2)
                     OR (difficulty = 5 AND next_scheduled <= ?)
                     OR (difficulty IN (0, 4, 50)
                         AND next_scheduled <= ? + ({_lookahead_seconds_case()})))
                {orderClause}
                LIMIT 1
            """, queryParams)

            result = cur.fetchone()
            if result is not None:
                return result[0]

        # Second query: get from next_added
        with _time_query('get_bingo.next_added'):
            cur.execute("""
                SELECT question FROM next_added
                WHERE length(question) >= 7
                ORDER BY timeStamp
                LIMIT 1
            """)

            result = cur.fetchone()
            if result is not None:
                _add_word(result[0])
                return result[0]

        # Third fallback: get from study order
        with _time_query('get_bingo.study_order'):
            result = _get_from_study_order(1, True)
            _add_word(result[0])
            return result[0]

    except Exception as e:
        # Log error and re-raise or handle appropriately
        print(f"Error in _get_bingo_from_cardbox: {e}")
        raise

def getNext (newCardbox = 0) :

  '''
  If you are putting a word in cardbox newCardbox now,
  returns the time (in Unix Epoch format) it needs to be reviewed
  '''
  now = int(time.time())
  day = 24*3600  # number of seconds in a day

  newCardbox = min(newCardbox, 12)

  random.seed()
  offset=random.randrange(day)

  sched = getSchedule(g.schedVersion)

  return int( now + (sched[newCardbox][0]*day) + (sched[newCardbox][1]*offset))

def isInCardbox(alpha):
  g.cur.execute('SELECT count(*) FROM questions WHERE question = ?', (alpha,))
  return g.cur.fetchone()[0] > 0

def insertIntoNextAdded(alphagrams):
  '''
  Takes in a list of alphagrams to add to next_added
  Does not check to make sure it's valid -- check before you send here
  '''

  now = int(time.time())
  command = "insert into next_added (question, timeStamp) values (?, ?)"
  added = [ ]
  for alpha in alphagrams:
    try:
      g.cur.execute(command, (alpha, now))
      added.append(alpha)
    except lite.IntegrityError:
      pass # duplicate tried to be inserted
  dbClean()

def getDBFile():
  ''' Return the path to a user's cardbox '''
  filename = os.path.join(sys.path[0], 'cardbox-data', f'{g.uuid}.db')
  return filename

def getTempFile():
  ''' Return the path to a user's temporary cardbox, used during upload '''
  filename = os.path.join(sys.path[0], "temp-data", f'{g.uuid}.db')
  return filename

# Canonical schema for a user cardbox. Single source of truth for both creating
# a fresh cardbox (initCardbox) and validating an uploaded one (uploadCardbox).
_QUESTIONS_DDL = ("create table questions (question varchar(16), correct integer, incorrect integer, "
                  "streak integer, last_correct integer, difficulty integer, "
                  "cardbox integer, next_scheduled integer)")
_QUESTIONS_COLUMNS = {'question', 'correct', 'incorrect', 'streak', 'last_correct',
                      'difficulty', 'cardbox', 'next_scheduled'}

def _ensureCardboxSchema(con, create_if_missing):
  ''' Make sure an open cardbox database has the tables, indexes, and seed rows
      the app needs.

      Returns True if the database is usable, False otherwise. When
      create_if_missing is False the caller is validating an uploaded cardbox:
      a missing questions table, a questions table without the expected
      columns, or duplicate questions all make the file unacceptable. '''
  now = int(time.time())
  try:
    cur = con.cursor()
    cur.execute("select name from sqlite_master where type='table'")
    tables = {x[0] for x in cur.fetchall()}
    if 'questions' not in tables:
      if not create_if_missing:
        return False
      cur.execute(_QUESTIONS_DDL)
    elif not create_if_missing:
      cur.execute("pragma table_info(questions)")
      columns = {row[1] for row in cur.fetchall()}
      if not _QUESTIONS_COLUMNS.issubset(columns):
        return False

    if 'cleared_until' not in tables:
      cur.execute("create table cleared_until (timeStamp integer)")
    if 'new_words_at' not in tables:
      cur.execute("create table new_words_at (timeStamp integer)")
    if 'next_Added' not in tables:
      cur.execute("create table next_Added (question varchar(16), timeStamp integer)")
    # Creating the unique index also rejects uploaded cardboxes whose questions
    # table contains duplicate question values.
    cur.execute("create unique index if not exists question_index on questions(question)")
    cur.execute("create unique index if not exists next_added_question_idx on next_added(question)")
    # Create the indexes the hot queries depend on, if missing. Guarded by
    # PRAGMA index_list so the common case is a cheap read-only check (no
    # per-request schema write lock).
    cur.execute("pragma index_list('questions')")
    existing = {row[1] for row in cur.fetchall()}
    stmts = {
      'idx_q_cardbox_sched': "create index idx_q_cardbox_sched on questions(cardbox, next_scheduled)",
      'idx_q_diff_sched': "create index idx_q_diff_sched on questions(difficulty, next_scheduled)",
      'idx_q_next_sched': "create index idx_q_next_sched on questions(next_scheduled, cardbox)",
    }
    for name, stmt in stmts.items():
      if name not in existing:
        cur.execute(stmt)

    cur.execute("select * from cleared_until")
    row = cur.fetchone()
    if row is None:
      cur.execute("insert into cleared_until values (?)", (now,))

    cur.execute("select * from new_words_at")
    row = cur.fetchone()
    if row is None:
      cur.execute("insert into new_words_at values (?)", (now+1,))

  except:
    return False

  return True

def checkCardboxDatabase ():
  ''' Does this database have a questions table? If not return false. If so, return true.
        If other aux tables are missing, create them. This could be a Zyzzyva cardbox uploaded '''
  return _ensureCardboxSchema(g.con, create_if_missing=True)

def reset_start_score():
  ''' Send a request to stats/resetStartScore to reset cardbox movment after upload
  '''
  score = getCardboxScore()
  url = 'http://stats:5000/resetStartScore'
  resp = xu.check401(requests.post(url, headers=g.headers, json={"score": score})).json()
  if not resp["success"]:
    app.logger.info(f"Unable to reset cardbox score on upload for {g.uuid}. See stats log for more info.")
  return
