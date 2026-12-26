"""Search queries used by /getQuizList (issue #747)."""
from helpers import TEST_UUID, statements_containing


def test_completed_search_uses_recent_candidate_quiz_ids(client, db):
    db.script_all([(11,), (10,)])

    resp = client.post("/resetQuizList", json={
        "searchType": "completed", "action": "resetall"})

    assert resp.status_code == 200
    assert resp.get_json() == {"count": 2, "quizids": [11, 10]}

    searches = statements_containing(db, "select d.quiz_id")
    assert len(searches) == 1
    sql, params = searches[0]
    lowered = sql.lower()
    assert "select distinct quiz_id" in lowered
    assert "last_answered > date_sub(curdate(), interval %s day)" in lowered
    assert "max(d.last_answered) > date_sub(curdate(), interval %s day)" in lowered
    assert lowered.count("date_sub(curdate(), interval %s day)") == 2
    assert "having sum(d.completed) = count(*)" in lowered
    assert params == [TEST_UUID, 4, TEST_UUID, 4]

    update = statements_containing(db, "update quiz_user_detail set locked=0")
    assert update[0][1] == [TEST_UUID, 11, 10]


def test_completed_search_with_no_candidates_skips_reset(client, db):
    db.script_all([])

    resp = client.post("/resetQuizList", json={
        "searchType": "completed", "action": "resetall"})

    assert resp.status_code == 200
    assert resp.get_json() == {"count": 0, "quizids": []}
    assert not statements_containing(
        db, "update quiz_user_detail set locked=0")


def test_my_quizzes_excludes_only_completed_candidates(client, db):
    db.script_all(
        [(10,)],          # subscriptions
        [(11,), (12,)],   # bookmarks
        [(10,), (11,)],   # completed candidates to discard
    )

    resp = client.post("/resetQuizList", json={
        "searchType": "myQuizzes", "action": "resetall"})

    assert resp.status_code == 200
    assert resp.get_json() == {"count": 1, "quizids": [12]}

    candidates = statements_containing(db, "select q.quiz_id")
    assert len(candidates) == 1
    sql, params = candidates[0]
    lowered = sql.lower()
    assert lowered.count("not exists") == 2
    assert "d.completed = 0" in lowered
    assert "d.completed is null" in lowered
    assert "sum(completed)" not in lowered
    assert params == [TEST_UUID] * 5

    update = statements_containing(db, "update quiz_user_detail set locked=0")
    assert update[0][1] == [TEST_UUID, 12]


def test_my_quizzes_keeps_untried_bookmark_and_cardbox(client, db):
    db.script_all(
        [(10,)],                   # subscriptions
        [(11,)],                   # bookmark
        [(10,)],                   # completed candidate to discard
        [(11, "Untried", 24)],     # quiz metadata
        [],                        # user progress
        [(11,)],                   # batch bookmarks
    )

    resp = client.post("/getQuizList", json={
        "searchType": "myQuizzes", "lexicon": "CSW"})

    assert resp.status_code == 200
    result = resp.get_json()
    assert result["-1"]["quizid"] == -1
    assert result["-1"]["quizname"] == "Cardbox"
    assert result["0"]["quizid"] == 11
    assert result["0"]["status"] == "Inactive"
    assert result["0"]["untried"] == 24
    assert result["0"]["bookmarked"] is True
