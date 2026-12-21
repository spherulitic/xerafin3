"""Targeted release support for prefetched questions (Alphashark adapter)."""
from quiz import views

from helpers import TEST_UUID, FakeResponse, RoutedShim, statements_containing

QUIZID = 42


def test_release_only_unlocks_questions_without_selecting(client, db):
    resp = client.post("/getQuestions", json={
        "isCardbox": False,
        "quizid": QUIZID,
        "numQuestions": 0,
        "releaseAlphas": ["AEINRT", "AEINRT", "", "EOPRST", 7],
    })

    assert resp.status_code == 200
    assert resp.get_json() == {"questions": [], "eof": False}

    updates = statements_containing(db, "update quiz_user_detail")
    assert len(updates) == 2
    assert all("set locked = 0" in sql for sql, _ in updates)
    assert all("completed = 0" in sql for sql, _ in updates)
    assert [params for _, params in updates] == [
        (QUIZID, TEST_UUID, "AEINRT"),
        (QUIZID, TEST_UUID, "EOPRST"),
    ]
    assert statements_containing(db, "select alphagram from quiz_user_detail") == []


def test_release_runs_before_selection_and_keeps_other_state(client, db, monkeypatch):
    db.script_all([("AEINRT",)])
    shim = RoutedShim({
        "http://lexicon:5000/getManyAnagrams": FakeResponse(200, {
            "AEINRT": ["RETAIN", "RETINA"],
        }),
        "http://lexicon:5000/getWordInfo": FakeResponse(200, {
            "definition": "x", "front_hooks": "", "back_hooks": "",
            "lexicon_symbols": "",
        }),
        "http://lexicon:5000/getDots": FakeResponse(200, [0, 0]),
        "http://cardbox:5000/getAuxInfo": FakeResponse(200, {"aux": {}}),
    })
    monkeypatch.setattr(views, "requests", shim)

    resp = client.post("/getQuestions", json={
        "isCardbox": False,
        "quizid": QUIZID,
        "numQuestions": 1,
        "lock": True,
        "releaseAlphas": ["OTHER"],
    })

    assert resp.status_code == 200
    assert resp.get_json()["questions"][0]["alpha"] == "AEINRT"
    updates = statements_containing(db, "update quiz_user_detail")
    assert [sql for sql, _ in updates] == [
        "update quiz_user_detail\n         set locked = 0\n"
        "         where quiz_id = %s\n         and user_id = %s\n"
        "         and alphagram = %s\n         and completed = 0",
        "update quiz_user_detail\n       set locked = %s\n"
        "       where quiz_id = %s\n       and user_id = %s\n"
        "       and alphagram = %s",
    ]
    assert updates[0][1] == (QUIZID, TEST_UUID, "OTHER")
    assert updates[1][1] == (1, QUIZID, TEST_UUID, "AEINRT")


def test_release_ignores_invalid_lists_and_cardbox_quizid(client, db):
    resp = client.post("/getQuestions", json={
        "isCardbox": False,
        "quizid": -1,
        "numQuestions": 0,
        "releaseAlphas": ["AEINRT"],
    })
    assert resp.get_json() == {"questions": [], "eof": False}
    assert statements_containing(db, "update quiz_user_detail") == []
