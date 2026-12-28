"""Failure handling for lexicon lookups in getQuestions / cardbox endpoints."""
import pytest
import requests

import helpers

from cardbox import views


BASE = 1_700_000_000


class FakeResponse:
    def __init__(self, status, payload=None):
        self.status_code = status
        self._payload = payload

    def json(self):
        if self._payload is None:
            raise ValueError("Expecting value: line 1 column 1 (char 0)")
        return self._payload


def failing_post(error):
    calls = []

    def post(url, **kwargs):
        calls.append({"url": url, **kwargs})
        raise error

    return post, calls


def error_response(resp):
    """Unpack a Flask view's (response, status) error tuple."""
    response, status = resp
    return status, response.get_json()


def test_connection_error_returns_clean_json_503(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([("DUE", -1, 0, BASE - 60)], cleared_until=BASE)
    post, calls = failing_post(requests.ConnectionError("lexicon refused"))
    monkeypatch.setattr(views.requests, "post", post)

    with helpers.request_for(con, path="/getQuestions",
                             json={"numQuestions": 1}):
        resp = views.getQuestions()

    status, body = error_response(resp)
    assert status == 503
    assert body == {"error": "lexicon unavailable"}
    assert calls[0]["url"] == "http://lexicon:5000/getManyAnagrams"
    assert isinstance(calls[0]["timeout"], (int, float))


def test_timeout_returns_clean_json_503(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([("DUE", -1, 0, BASE - 60)], cleared_until=BASE)
    post, calls = failing_post(requests.Timeout("slow"))
    monkeypatch.setattr(views.requests, "post", post)

    with helpers.request_for(con, path="/getQuestions",
                             json={"numQuestions": 1}):
        resp = views.getQuestions()

    status, body = error_response(resp)
    assert status == 503
    assert body == {"error": "lexicon unavailable"}
    assert calls[0]["timeout"]


def test_non_200_returns_clean_json_503(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([("DUE", -1, 0, BASE - 60)], cleared_until=BASE)
    calls = []

    def post(url, **kwargs):
        calls.append(url)
        return FakeResponse(500)

    monkeypatch.setattr(views.requests, "post", post)

    with helpers.request_for(con, path="/getQuestions",
                             json={"numQuestions": 1}):
        resp = views.getQuestions()

    status, body = error_response(resp)
    assert status == 503
    assert body == {"error": "lexicon unavailable"}
    assert calls == ["http://lexicon:5000/getManyAnagrams"]


def test_invalid_json_returns_clean_json_503(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([("DUE", -1, 0, BASE - 60)], cleared_until=BASE)

    def post(url, **kwargs):
        return FakeResponse(200)

    monkeypatch.setattr(views.requests, "post", post)

    with helpers.request_for(con, path="/getQuestions",
                             json={"numQuestions": 1}):
        resp = views.getQuestions()

    status, body = error_response(resp)
    assert status == 503
    assert body == {"error": "lexicon unavailable"}


def test_unexpected_json_returns_clean_json_503(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([("DUE", -1, 0, BASE - 60)], cleared_until=BASE)

    def post(url, **kwargs):
        return FakeResponse(200, ["not", "a", "dict"])

    monkeypatch.setattr(views.requests, "post", post)

    with helpers.request_for(con, path="/getQuestions",
                             json={"numQuestions": 1}):
        resp = views.getQuestions()

    status, body = error_response(resp)
    assert status == 503
    assert body == {"error": "lexicon unavailable"}


def test_401_still_propagates_as_downstream_error(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([("DUE", -1, 0, BASE - 60)], cleared_until=BASE)

    def post(url, **kwargs):
        return FakeResponse(401, {"error": "Unauthorized"})

    monkeypatch.setattr(views.requests, "post", post)

    with helpers.request_for(con, path="/getQuestions",
                             json={"numQuestions": 1}):
        with pytest.raises(views.xu.DownstreamError) as exc:
            views.getQuestions()

    assert exc.value.status_code == 401
    assert exc.value.body == {"error": "Unauthorized"}


def test_success_batches_anagrams_in_one_request(clock, monkeypatch):
    clock.now = BASE
    rows = [
        ("DUE1", -1, 0, BASE - 60),
        ("DUE2", -1, 0, BASE - 60),
    ]
    con = helpers.make_db(rows, cleared_until=BASE)
    calls = []

    class LexiconShim:
        def post(self, url, **kwargs):
            calls.append({"url": url, **kwargs})
            if url.endswith("/getManyAnagrams"):
                return FakeResponse(200, {"DUE1": ["DUE1"],
                                          "DUE2": ["DUE2"]})
            if url.endswith("/getWordsInfo"):
                return FakeResponse(200, {
                    word: {"front_hooks": "", "back_hooks": "",
                           "definition": "", "lexicon_symbols": ""}
                    for word in kwargs["json"]["words"]})
            if url.endswith("/getDotsBatch"):
                return FakeResponse(200, {word: [0, 0]
                                          for word in kwargs["json"]["words"]})
            raise AssertionError("unexpected request to " + url)

    monkeypatch.setattr(views, "requests", LexiconShim())

    with helpers.request_for(con, path="/getQuestions",
                             json={"numQuestions": 2}):
        resp = views.getQuestions()

    assert resp.status_code == 200
    body = resp.get_json()
    assert [q["alpha"] for q in body["questions"]] == ["DUE1", "DUE2"]
    anagram_calls = [c for c in calls if c["url"].endswith("/getManyAnagrams")]
    assert len(anagram_calls) == 1
    assert anagram_calls[0]["json"] == {"alphagrams": ["DUE1", "DUE2"]}
    assert isinstance(anagram_calls[0]["timeout"], (int, float))
    assert not any(c["url"].endswith("/getAnagrams") for c in calls)


def test_empty_selection_does_not_call_get_many_anagrams(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)
    monkeypatch.setattr(views, "makeWordsAvailable", lambda needed: None)

    def fail_many(alphas):
        pytest.fail("getManyAnagrams should not be called for an empty quiz")

    monkeypatch.setattr(views, "getManyAnagrams", fail_many)

    with helpers.request_for(con):
        quiz = views.getQuestionsFromCardbox(1, 0, None, False, False)

    assert quiz == {}


def test_lexicon_failure_rolls_back_partial_writes(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)

    def release_one(needed):
        con.execute(
            "insert into questions (question, correct, incorrect, streak, "
            "last_correct, difficulty, cardbox, next_scheduled) "
            "values ('NEW', 0, 0, 0, 0, -1, 0, ?)", (BASE - 1,))

    def fail_many(alphas):
        # Leave an uncommitted change behind, as a partial request would.
        con.execute("update questions set difficulty = 3 where question = 'NEW'")
        raise views.LexiconUnavailable("lexicon down")

    monkeypatch.setattr(views, "makeWordsAvailable", release_one)
    monkeypatch.setattr(views, "getManyAnagrams", fail_many)

    with helpers.request_for(con, path="/getQuestions",
                             json={"numQuestions": 1}):
        resp = views.getQuestions()

    status, body = error_response(resp)
    assert status == 503
    assert body == {"error": "lexicon unavailable"}
    assert con.execute(
        "select count(*) from questions where question = 'NEW'"
    ).fetchone()[0] == 0


def test_add_question_to_cardbox_returns_clean_json_503(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)
    post, calls = failing_post(requests.ConnectionError("lexicon refused"))
    monkeypatch.setattr(views.requests, "post", post)

    with helpers.request_for(con, path="/addQuestionToCardbox",
                             json={"question": "ABC"}):
        resp = views.addQuestionToCardbox()

    status, body = error_response(resp)
    assert status == 503
    assert body == {"error": "lexicon unavailable"}
    assert calls[0]["url"] == "http://lexicon:5000/getAnagrams"
    assert isinstance(calls[0]["timeout"], (int, float))
    assert con.execute(
        "select count(*) from questions where question = 'ABC'"
    ).fetchone()[0] == 0
