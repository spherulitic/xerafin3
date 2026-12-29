'''Xerafin sloth module'''

import MySQLdb
import MySQLdb.cursors
import os
import urllib
import json
import requests
import time
import secrets
from logging.config import dictConfig
from functools import lru_cache
import jwt # pylint: disable=E0401
from flask import jsonify, request, g # pylint: disable=E0401
import xerafinUtil.xerafinUtil as xu
from sloth import app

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
    g.countryId = auth_token.get('cardboxPrefs', {}).get('countryId', 0)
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

  # headers to send to other services
  g.headers = {"Accept": "application/json", "Authorization": raw_token}

  g.con = xu.getMysqlCon()
  g.cur = g.con.cursor(MySQLdb.cursors.DictCursor)

  return None

@app.after_request
def close_sqlite(response):
  '''Close the cursor to the cardbox database'''
  # In a crash, g.con might not have been set up correctly
  if hasattr(g, 'con') and g.con:
    g.con.commit()
    g.con.close()
  return response

@app.route("/", methods=['GET', 'POST'])
def default():
  return "Xerafin Sloth Service"

@app.route("/getSlothRankings", methods=['POST'])
def getRankings():
  try:
    params = request.get_json()
    alpha = params.get('alpha')
    lexicon = 'CSW24'

    rankings = getAlphaRankings(alpha, lexicon)
    return jsonify(rankings)

  except Exception as e:
    app.logger.error(f'Error getting sloth rankings for {alpha}: {e}', exc_info=True)
    return jsonify({"error": "Internal server error"}), 500

@app.route("/getSlothStats", methods=['GET'])
def getStats():
  try:
    query = """
      SELECT
        COUNT(DISTINCT alphagram) AS uAttempts,
        COUNT(alphagram) AS tAttempts,
        COUNT(DISTINCT CASE WHEN correct >= 100 THEN alphagram END) AS uComplete,
        COUNT(CASE WHEN correct >= 100 THEN alphagram END) AS tComplete,
        COUNT(DISTINCT CASE WHEN correct >= 100 AND accuracy >= 100 THEN alphagram END) AS uPerfect,
        COUNT(CASE WHEN correct >= 100 AND accuracy >= 100 THEN alphagram END) AS tPerfect
      FROM sloth_completed
      WHERE userid = %s AND date = CURDATE()
    """
    g.cur.execute(query, (g.uuid,))
    row = g.cur.fetchone()

    output = {
      'uAttempts': row['uAttempts'],
      'tAttempts': row['tAttempts'],
      'uComplete': row['uComplete'],
      'tComplete': row['tComplete'],
      'uPerfect': row['uPerfect'],
      'tPerfect': row['tPerfect']
    }

    return jsonify(output)

  except Exception as e:
    app.logger.error(f"Error getting sloth stats: {e}", exc_info=True)
    return jsonify({"error": "Internal server error"}), 500

@app.route("/getInvaderHighScores", methods=['GET', 'POST'])
def getInvaderHighScores():
  '''Return the requesting user's all-time and today's Cardbox Invaders scores.'''
  try:
    g.cur.execute("SELECT score FROM invaders_personal WHERE userid = %s", (g.uuid,))
    row = g.cur.fetchone()
    personal = row['score'] if row else 0

    g.cur.execute("SELECT score FROM invaders_daily WHERE userid = %s AND dateStamp = CURDATE()", (g.uuid,))
    row = g.cur.fetchone()
    daily = row['score'] if row else 0

    return jsonify({"personal": personal, "daily": {"score": daily}})

  except Exception as e:
    app.logger.error(f"Error getting invader high scores: {e}", exc_info=True)
    return jsonify({"error": "Internal server error"}), 500

@app.route("/setInvaderHighScores", methods=['GET', 'POST'])
def setInvaderHighScores():
  '''Record a Cardbox Invaders score, keeping the best all-time and daily score.'''
  try:
    params = request.get_json(force=True)
    score = int(params.get("score", 0))

    g.cur.execute("SELECT score FROM invaders_personal WHERE userid = %s", (g.uuid,))
    row = g.cur.fetchone()
    if row is None:
      g.cur.execute("INSERT INTO invaders_personal (userid, score) VALUES (%s, %s)", (g.uuid, score))
      personal = score
    elif score > row['score']:
      g.cur.execute("UPDATE invaders_personal SET score = %s WHERE userid = %s", (score, g.uuid))
      personal = score
    else:
      personal = row['score']

    g.cur.execute("SELECT score FROM invaders_daily WHERE userid = %s AND dateStamp = CURDATE()", (g.uuid,))
    row = g.cur.fetchone()
    if row is None:
      g.cur.execute("INSERT INTO invaders_daily (userid, dateStamp, score) VALUES (%s, CURDATE(), %s)", (g.uuid, score))
      daily = score
    elif score > row['score']:
      g.cur.execute("UPDATE invaders_daily SET score = %s WHERE userid = %s AND dateStamp = CURDATE()", (score, g.uuid))
      daily = score
    else:
      daily = row['score']

    return jsonify({"personal": personal, "daily": {"score": daily}})

  except (ValueError, TypeError):
    return jsonify({"error": "Invalid score"}), 400
  except Exception as e:
    app.logger.error(f"Error setting invader high scores: {e}", exc_info=True)
    g.con.rollback()
    return jsonify({"error": "Internal server error"}), 500

@app.route('/slothWriteActive', methods=['POST'])
def start_game():
  """
  WRITE_ACTIVE - Create new game session
  Returns: { 'token': 'game_token' }
  """
  try:
    data = request.get_json()
    alpha = data.get('alpha')
    lexicon = 'CSW24' # see issue 266

    # Validate input
    if not alpha or not lexicon:
        return jsonify({"error": "Missing alpha or lexicon"}), 400

    # Generate token and timestamp
    token = secrets.token_hex(20)  # Equivalent to bin2hex(openssl_random_pseudo_bytes(20))
    start_time = time.time()  # Equivalent to microtime(true)

    # Insert into database
    query = """
        INSERT INTO sloth_active
        (userid, alphagram, date, start_time, token, lex)
        VALUES (%s, %s, NOW(), %s, %s, %s)
    """
    g.cur.execute(query, (g.uuid, alpha, start_time, token, lexicon))

    return jsonify({'token': token})

  except Exception as e:
    app.logger.error(f"Error starting game: {e}", exc_info=True)
    g.con.rollback()
    return jsonify({"error": "Internal server error"}), 500

@app.route('/slothAbortActive', methods=['POST'])
def abort_game():
  """
  ABORT_ACTIVE - Cancel/delete an active game session.
  Expects JSON: {'token': 'game_token_string'}
  """
  try:
    data = request.get_json()
    token = data.get('token')

    if not token:
        return jsonify({'error': 'Missing game token'}), 400

    # Delete the active session for THIS user and THIS token
    # This ensures users can only abort their own games.
    query = """
        DELETE FROM sloth_active
        WHERE userid = %s AND token = %s
    """
    g.cur.execute(query, (g.uuid, token))

    # Check if a row was actually deleted
    if g.cur.rowcount == 0:
      # This could mean the token was invalid or the game already ended
      app.logger.warning(f"No active game found for user {g.uuid} with token {token}")
      # You might still return success, or a specific message
      return jsonify({'status': 'no_active_game_found'}), 200

    return jsonify({'status': 'game_aborted'})

  except Exception as e:
    app.logger.error(f"Error aborting game: {e}", exc_info=True)
    g.con.rollback()
    return jsonify({'error': 'Internal server error'}), 500

@app.route('/slothComplete', methods=['POST'])
def complete_game():
  """
  WRITE_COMPLETED - Save completed game results and notify chat.
  Expects JSON: {
    'token': 'game_token_string',
    'correct': 95,
    'accuracy': 98.5,
  }
  """
  try:
    data = request.get_json()
    token = data.get('token')
    correct = data.get('correct')
    accuracy = data.get('accuracy')

    # Validate required fields
    if not all([token, correct, accuracy]):
      return jsonify({'error': 'Missing required fields'}), 400

    # First, get the active game to verify it exists and get details
    get_active_query = """
      SELECT userid, alphagram, lex, start_time
      FROM sloth_active
      WHERE token = %s AND userid = %s
    """
    g.cur.execute(get_active_query, (token, g.uuid))
    active_game = g.cur.fetchone()

    if not active_game:
      # No active game: this may be a client retry after the game was already
      # recorded (a propagated 401 aborted the response after the commit).
      # Be idempotent - if the completion exists, re-send the record chat
      # announcement and return success instead of 404.
      completed = _get_completed_game(token)
      if not completed:
        return jsonify({'error': 'Active game not found or unauthorized'}), 404
      chat_sent = False
      if completed['correct'] >= 50 and isTopScore(token, completed['alphagram'], completed['lex']):
        chat_sent = _submit_record_chat(g.uuid, completed['alphagram'],
                                        completed['correct'], completed['accuracy'])
      return jsonify({'status': 'game_completed', 'chat_sent': chat_sent,
                      'time_taken': completed['time_taken']})

    # Calculate time taken
    time_taken = time.time() - active_game['start_time']

    # 1. Insert into completed games
    insert_completed_query = """
      INSERT INTO sloth_completed
      (userid, alphagram, lex, time_taken, correct, accuracy, date, token)
      VALUES (%s, %s, %s, %s, %s, %s, NOW(), %s)
    """
    try:
      g.cur.execute(insert_completed_query, (
        g.uuid,
        active_game['alphagram'],
        active_game['lex'],
        time_taken,
        correct,
        accuracy,
        token
      ))
    except MySQLdb.IntegrityError:
      # A concurrent request with the same token recorded the game first
      # (sloth_completed.token is unique). That request also announces the
      # record, so only report success here.
      g.con.rollback()
      completed = _get_completed_game(token)
      if not completed:
        raise
      return jsonify({'status': 'game_completed', 'chat_sent': False,
                      'time_taken': completed['time_taken']})

    # 2. Delete from active games
    delete_active_query = """
      DELETE FROM sloth_active
      WHERE token = %s AND userid = %s
    """
    g.cur.execute(delete_active_query, (token, g.uuid))

    # 3. Submit to chat if it's a record (correct >= 100)
    # Commit the game result before the (best-effort) chat notification so a
    # propagated 401 doesn't lose it or cause a duplicate row on client retry.
    g.con.commit()

    chat_sent = False
    if correct >= 50 and isTopScore(token, active_game['alphagram'], active_game['lex']):
      chat_sent = _submit_record_chat(g.uuid, active_game['alphagram'],
                                      correct, accuracy)

    return jsonify({
      'status': 'game_completed',
      'chat_sent': chat_sent,
      'time_taken': time_taken
    })

  except xu.DownstreamError:
    raise
  except Exception as e:
    app.logger.error(f"Error completing game: {e}")
    g.con.rollback()
    return jsonify({'error': 'Internal server error'}), 500

def _get_completed_game(token):
  '''
  Returns the current user's completed game with this token, or None.
  '''
  query = """
    SELECT userid, alphagram, lex, time_taken, correct, accuracy
    FROM sloth_completed
    WHERE token = %s AND userid = %s
  """
  g.cur.execute(query, (token, g.uuid))
  return g.cur.fetchone()

def _submit_record_chat(userid, alpha, correct, accuracy):
  '''
  Announce a new record in Subword Sloth in chat.
  Returns True if the chat message was submitted, False if it failed.
  '''
  try:
    # Get user info for chat message
    user_info = getUserAttributes([userid])
    username = user_info[0].get('name', 'A player')

    # Build chat message. The chat front end turns [[sloth:ALPHA]] into a
    # button that starts a drill for the viewer's own lexicon.
    if correct >= 100 and accuracy >= 100:
      message = f"{username} has set a new record in Subword Sloth with a perfect score! Try [[sloth:{alpha}]] yourself!"
    else:
      message = f"{username} has set a new record in Subword Sloth! Try [[sloth:{alpha}]] yourself!"

    internal_token = os.environ.get('CHAT_INTERNAL_TOKEN')
    if not internal_token:
      app.logger.error("Chat notification failed: CHAT_INTERNAL_TOKEN not configured")
      return False

    # Call chat service
    chat_response = xu.check401(requests.post(
      'http://chat:5000/submitSystemChat',
      headers={**g.headers, 'X-Internal-Token': internal_token},
      json={
          'account': 'sloth',
          'chatText': message
      },
      timeout=5
    ))
    return chat_response.status_code == 200

  except xu.DownstreamError:
    raise
  except Exception as chat_error:
    app.logger.error(f"Chat notification failed: {chat_error}", exc_info=True)
    # Don't fail the whole request if chat fails
    return False

def getAlphaRankings(alpha, lexicon):
  try:
    # Get the game results
    query = """
    SELECT userid, time_taken, correct, accuracy, date
    FROM sloth_completed
    WHERE alphagram = %s AND lex = %s
    ORDER BY correct DESC, accuracy DESC, time_taken ASC LIMIT 5
    """

    g.cur.execute(query, (alpha, lexicon))
    rows = g.cur.fetchall()

    # Extract unique user IDs for batch lookup
    user_ids = list({row['userid'] for row in rows})

    user_attributes = getUserAttributes(user_ids)
    user_info = {user["userid"]: user for user in user_attributes}
    # Build rankings with merged data
    rankings = []
    for rank, row in enumerate(rows, 1):
      user_data = user_info.get(row['userid'], {})
      ranking = {
        'rank': rank,
        'name': user_data.get('name', 'Unknown User'),
        'photo': user_data.get('photo'),
        'countryId': user_data.get('countryId', 0),
        'time': row['time_taken'],
        'correct': row['correct'],
        'accuracy': row['accuracy'],
        'date': row['date']
      }
      if g.uuid == row['userid']:
        ranking['isMe'] = True
      rankings.append(ranking)

    return rankings
  except Exception as e:
    app.logger.error(f'Error in getAlphaRankings for {alpha}', exc_info=True)
    raise e

def isTopScore(token, alphagram, lexicon):
  """
  Check if the completed game with this token is rank #1 for its alphagram.
  Uses the same ranking logic as get_rank() but compares tokens.
  """
  query = """
    SELECT token
    FROM sloth_completed
    WHERE alphagram = %s AND lex = %s
    ORDER BY correct DESC, accuracy DESC, time_taken ASC, date DESC
    LIMIT 1
  """

  g.cur.execute(query, (alphagram, lexicon))
  top_score = g.cur.fetchone()

  # If our token is at the top of the sorted results, we're rank #1
  return top_score and top_score['token'] == token

def getUserAttributes(user_list):
  '''
     Returns a list of dictionaries
     [ {"userid": uuid, "name": name, "photo": photo}, { .... } ]
  '''
  if not user_list:
    return []

  try:
    headers = {**g.headers, 'X-Caller-Service': 'sloth'}
    response = xu.check401(requests.post('http://login:5000/getUserNamesAndPhotos',
                   headers=headers,
                   json={'userList': user_list},
                   timeout=10))
    if response.status_code == 200:
      return response.json()
    return { }
  except requests.exceptions.RequestException as e:
    app.logger.error(f'Error fetching user data: {e}')
    return { }
