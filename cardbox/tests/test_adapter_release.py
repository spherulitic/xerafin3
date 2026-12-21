"""Targeted release of prefetched cardbox questions (Alphashark adapter)."""
import helpers

from cardbox import views


BASE = 1_700_000_000
DAY = 86400


class FakeResponse:
    def __init__(self, status, payload):
        self.status_code = status
        self._payload = payload

    def json(self):
        return self._payload


def difficulties(con):
    return helpers.difficulty_map(con)


def test_release_only_unlocks_targeted_rows(clock):
    clock.now = BASE
    rows = [
        ("RESCHED_LOCKED", 6, 0, BASE + DAY),
        ("NORMAL_LOCKED", 3, 0, BASE + DAY),
        ("UNTOUCHED", 6, 0, BASE + DAY),
        ("OPEN", 0, 0, BASE + DAY),
    ]
    con = helpers.make_db(rows, cleared_until=BASE)

    with helpers.request_for(
            con, path="/getQuestions",
            json={"numQuestions": 0,
                  "releaseAlphas": ["RESCHED_LOCKED", "NORMAL_LOCKED",
                                    "RESCHED_LOCKED", "", 4]}):
        resp = views.getQuestions()

    assert resp.get_json() == {"questions": [], "eof": False}
    assert difficulties(con) == {
        "RESCHED_LOCKED": 5,
        "NORMAL_LOCKED": 0,
        "UNTOUCHED": 6,
        "OPEN": 0,
    }


def test_release_runs_before_selection(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db(
        [("RESCHED_LOCKED", 6, 0, BASE + DAY)], cleared_until=BASE + DAY)
    seen = {}

    def fake_questions(numQuestions, *args, **kwargs):
        seen["difficulty"] = difficulties(con)["RESCHED_LOCKED"]
        return {"RESCHED_LOCKED": ["SNOOZED"]}

    class LexiconShim:
        def post(self, url, headers=None, json=None, timeout=None):
            if url.endswith("/getWordsInfo"):
                return FakeResponse(
                    200, {word: {"front_hooks": "", "back_hooks": "",
                                 "definition": "", "lexicon_symbols": ""}
                          for word in json["words"]})
            if url.endswith("/getDotsBatch"):
                return FakeResponse(
                    200, {word: [0, 0] for word in json["words"]})
            raise AssertionError("unexpected request to " + url)

    monkeypatch.setattr(views, "getQuestionsFromCardbox", fake_questions)
    monkeypatch.setattr(views, "requests", LexiconShim())

    with helpers.request_for(
            con, path="/getQuestions",
            json={"numQuestions": 1,
                  "releaseAlphas": ["RESCHED_LOCKED"]}):
        resp = views.getQuestions()

    assert seen["difficulty"] == 5
    body = resp.get_json()
    assert body["eof"] is False
    assert body["questions"][0]["alpha"] == "RESCHED_LOCKED"
