"""Sloth uses the server-decided submitQuestion cardbox contract (#712)."""
from quiz import views

from helpers import FakeResponse, RoutedShim, statements_containing


def sloth_submit(**overrides):
    data = {
        "question": "AEINRT",
        "correct": True,
        "quizid": -1,
        "servedCardbox": 3,
        "cardboxEligible": True,
        "incrementQ": False,
    }
    data.update(overrides)
    return data


def cardbox_result(cardbox, score):
    return FakeResponse(200, {
        "status": "success",
        "auxInfo": {"alpha": "AEINRT", "aux": {"cardbox": cardbox}},
        "score": score,
    })


def submit(client, **overrides):
    return client.post("/submitQuestion", json=sloth_submit(**overrides))


def routed(monkeypatch):
    shim = RoutedShim({
        "http://cardbox:5000/getCardboxScore": FakeResponse(200, {"score": 12}),
        "http://cardbox:5000/getAuxInfo": FakeResponse(
            200, {"alpha": "AEINRT", "aux": {"cardbox": 3}}),
        "http://cardbox:5000/correct": cardbox_result(4, 14),
        "http://cardbox:5000/wrong": cardbox_result(0, 9),
    })
    monkeypatch.setattr(views, "requests", shim)
    return shim


def urls(shim):
    return [call["url"] for call in shim.calls]


def test_complete_due_word_advances_the_cardbox(client, monkeypatch):
    shim = routed(monkeypatch)

    resp = submit(client)

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["cardboxUpdated"] is True
    assert body["score"] == 14
    correct = [call for call in shim.calls
               if call["url"] == "http://cardbox:5000/correct"]
    assert correct[0]["json"] == {"alpha": "AEINRT", "cardbox": 4}
    assert "http://cardbox:5000/wrong" not in urls(shim)


def test_partial_due_word_is_marked_wrong_and_demoted(client, monkeypatch):
    shim = routed(monkeypatch)

    resp = submit(client, correct=False)

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["cardboxUpdated"] is True
    wrong = [call for call in shim.calls
             if call["url"] == "http://cardbox:5000/wrong"]
    assert wrong[0]["json"] == {"alpha": "AEINRT"}
    assert "http://cardbox:5000/correct" not in urls(shim)


def test_partial_not_due_card_is_still_marked_wrong_and_demoted(
        client, monkeypatch):
    shim = routed(monkeypatch)

    resp = submit(client, correct=False, cardboxEligible=False)

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["cardboxUpdated"] is True
    assert "http://cardbox:5000/wrong" in urls(shim)
    assert "http://cardbox:5000/correct" not in urls(shim)


def test_complete_not_due_card_is_left_alone(client, monkeypatch):
    shim = routed(monkeypatch)

    resp = submit(client, cardboxEligible=False)

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["cardboxUpdated"] is False
    assert body["score"] == 12
    assert "http://cardbox:5000/correct" not in urls(shim)
    assert "http://cardbox:5000/wrong" not in urls(shim)
    assert "http://cardbox:5000/getCardboxScore" in urls(shim)


def test_wrong_word_outside_cardbox_does_not_reschedule(client, monkeypatch):
    shim = routed(monkeypatch)

    resp = submit(client, correct=False, servedCardbox=None,
                  cardboxEligible=False)

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["cardboxUpdated"] is False
    assert "http://cardbox:5000/correct" not in urls(shim)
    assert "http://cardbox:5000/wrong" not in urls(shim)


def test_legacy_cardbox_field_no_longer_reschedules(client, db, monkeypatch):
    shim = routed(monkeypatch)

    resp = client.post("/submitQuestion", json={
        "question": "AEINRT", "correct": True, "quizid": -1,
        "incrementQ": False, "cardbox": 3})

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["cardboxUpdated"] is False
    assert "http://cardbox:5000/correct" not in urls(shim)
    assert "http://cardbox:5000/wrong" not in urls(shim)
    assert statements_containing(db, "update quiz_user_detail set correct=1")
