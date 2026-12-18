"""Cardbox credit for completed concrete alphagrams on blank questions (#831).

The ``?`` key never touches the cardbox, but once every word for a concrete
alphagram (core + supplied letter) has been answered correctly, that existing
due card advances like a normal correct answer.
"""
from quiz import views

from helpers import (FakeResponse, RequestsShim, RoutedShim,
                     TEST_UUID, statements_containing)

QUIZID = 42


def submit(client, question, completed, correct=True, quizid=QUIZID):
    return client.post("/submitQuestion", json={
        "question": question, "correct": correct, "quizid": quizid,
        "incrementQ": False, "servedCardbox": None,
        "cardboxEligible": False, "completedAlphas": completed,
    })


def aux(cardbox, difficulty, **extra):
    data = {}
    if cardbox is not None:
        data["cardbox"] = cardbox
    if difficulty is not None:
        data["difficulty"] = difficulty
    data.update(extra)
    return FakeResponse(200, {"alpha": "X", "aux": data})


def moved(score):
    return FakeResponse(200, {
        "status": "success",
        "auxInfo": {"alpha": "X", "aux": {"cardbox": 2}},
        "score": score,
    })


def calls_to(calls, url):
    return [call for call in calls if call["url"] == url]


def test_completed_concrete_alpha_advances_due_card(client, db, monkeypatch):
    calls = []
    shim = RequestsShim([aux(2, 0), moved(15)], calls)
    monkeypatch.setattr(views, "requests", shim)

    resp = submit(client, "EIKNPR?", ["EIJKNPR"])

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["cardboxUpdated"] is True
    assert body["score"] == 15
    assert body["aux"] == {"alpha": "EIKNPR?", "aux": {}}

    assert calls_to(calls, "http://cardbox:5000/getAuxInfo")[0]["json"] == {
        "alpha": "EIJKNPR"}
    correct_call = calls_to(calls, "http://cardbox:5000/correct")[0]
    assert correct_call["json"] == {"alpha": "EIJKNPR", "cardbox": 3}
    assert calls_to(calls, "http://cardbox:5000/wrong") == []
    assert calls_to(calls, "http://cardbox:5000/getCardboxScore") == []

    updates = statements_containing(db, "update quiz_user_detail set correct=1")
    assert updates[0][1] == ("EIKNPR?", TEST_UUID, QUIZID)


def test_two_substitution_groups_advance_independently(client, db, monkeypatch):
    calls = []
    shim = RequestsShim([aux(1, 0), moved(11), aux(4, 2), moved(12)], calls)
    monkeypatch.setattr(views, "requests", shim)

    resp = submit(client, "AAIINR?", ["AAIINRT", "AADIINR"])

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["cardboxUpdated"] is True
    assert body["score"] == 12
    correct_calls = calls_to(calls, "http://cardbox:5000/correct")
    assert [call["json"] for call in correct_calls] == [
        {"alpha": "AAIINRT", "cardbox": 2},
        {"alpha": "AADIINR", "cardbox": 5},
    ]


def test_not_in_cardbox_and_not_due_are_untouched(client, db, monkeypatch):
    calls = []
    shim = RequestsShim([
        aux(None, None),
        aux(3, 4),
        FakeResponse(200, {"score": 9}),
    ], calls)
    monkeypatch.setattr(views, "requests", shim)

    resp = submit(client, "AAIINR?", ["AAIINRT", "AADIINR"])

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["cardboxUpdated"] is False
    assert body["score"] == 9
    assert calls_to(calls, "http://cardbox:5000/correct") == []
    assert calls_to(calls, "http://cardbox:5000/wrong") == []


def test_wrong_blank_submit_never_touches_cardbox_credit(
        client, db, monkeypatch):
    shim = RoutedShim({
        "http://cardbox:5000/getCardboxScore": FakeResponse(200, {"score": 9}),
    })
    monkeypatch.setattr(views, "requests", shim)

    resp = submit(client, "AAIINR?", ["AAIINRT", "AADIINR"], correct=False)

    assert resp.status_code == 200
    assert resp.get_json()["cardboxUpdated"] is False
    assert [call["url"] for call in shim.calls] == [
        "http://cardbox:5000/getCardboxScore"]


def test_retry_after_advance_does_not_advance_twice(client, db, monkeypatch):
    calls = []
    shim = RequestsShim([
        aux(2, 0),
        moved(15),
        aux(3, 4),                      # rescheduled: no longer due
        FakeResponse(200, {"score": 15}),
    ], calls)
    monkeypatch.setattr(views, "requests", shim)

    first = submit(client, "EIKNPR?", ["EIJKNPR"])
    second = submit(client, "EIKNPR?", ["EIJKNPR"])

    assert first.get_json()["cardboxUpdated"] is True
    assert second.get_json()["cardboxUpdated"] is False
    assert len(calls_to(calls, "http://cardbox:5000/correct")) == 1


def test_invalid_and_duplicate_completed_alphas_are_ignored(
        client, db, monkeypatch):
    calls = []
    shim = RequestsShim([aux(1, 0), moved(11)], calls)
    monkeypatch.setattr(views, "requests", shim)

    resp = submit(client, "AAIINR?", [
        "AAIINRT", "AAIINRT",   # duplicate
        "AAIINR?",              # blank key itself
        "AEINRT",               # wrong length
        "AADIINR?X",            # contains wildcard/malformed
        "AAIINRTX",             # too long
    ])

    assert resp.status_code == 200
    assert resp.get_json()["cardboxUpdated"] is True
    aux_calls = calls_to(calls, "http://cardbox:5000/getAuxInfo")
    assert [call["json"] for call in aux_calls] == [{"alpha": "AAIINRT"}]
    correct_calls = calls_to(calls, "http://cardbox:5000/correct")
    assert [call["json"] for call in correct_calls] == [
        {"alpha": "AAIINRT", "cardbox": 2}]


def test_ephemeral_blank_drill_credits_cardbox_without_quiz_progress(
        client, db, monkeypatch):
    calls = []
    shim = RequestsShim([aux(1, 0), moved(11)], calls)
    monkeypatch.setattr(views, "requests", shim)

    resp = submit(client, "EIKNPR?", ["EIJKNPR"], quizid=-1)

    assert resp.status_code == 200
    assert resp.get_json()["cardboxUpdated"] is True
    assert statements_containing(db, "quiz_user_detail") == []


def test_blank_key_never_reaches_cardbox(client, db, monkeypatch):
    calls = []
    shim = RequestsShim([aux(2, 0), moved(15)], calls)
    monkeypatch.setattr(views, "requests", shim)

    submit(client, "EIKNPR?", ["EIJKNPR"])

    for call in calls:
        assert call["json"]["alpha"] != "EIKNPR?"
        assert "?" not in call["json"]["alpha"]
