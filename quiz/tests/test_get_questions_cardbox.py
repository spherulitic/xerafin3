"""Failure handling for quiz/getQuestions when cardbox misbehaves."""
import requests

from quiz import views

from helpers import FakeResponse, RequestsShim


def install(monkeypatch, *events):
    calls = []
    monkeypatch.setattr(views, "requests", RequestsShim(events, calls))
    return calls


def test_cardbox_connection_error_returns_clean_json_503(client, monkeypatch):
    calls = install(monkeypatch, requests.ConnectionError("cardbox refused"))
    resp = client.post("/getQuestions", json={})

    assert resp.status_code == 503
    assert resp.get_json() == {"error": "cardbox unavailable"}
    assert len(calls) == 1
    assert calls[0]["url"] == "http://cardbox:5000/getQuestions"
    assert isinstance(calls[0]["timeout"], (int, float))


def test_cardbox_timeout_returns_clean_json_503(client, monkeypatch):
    calls = install(monkeypatch, requests.Timeout("slow"))
    resp = client.post("/getQuestions", json={})

    assert resp.status_code == 503
    assert resp.get_json() == {"error": "cardbox unavailable"}
    assert calls[0]["timeout"]


def test_cardbox_html_500_is_not_json_decoded(client, monkeypatch):
    install(monkeypatch, FakeResponse(500))
    resp = client.post("/getQuestions", json={})

    assert resp.status_code == 503
    assert resp.get_json() == {"error": "cardbox unavailable"}


def test_cardbox_non_json_200_returns_clean_json_503(client, monkeypatch):
    install(monkeypatch, FakeResponse(200))
    resp = client.post("/getQuestions", json={})

    assert resp.status_code == 503
    assert resp.get_json() == {"error": "cardbox unavailable"}


def test_cardbox_unexpected_json_returns_clean_json_503(client, monkeypatch):
    install(monkeypatch, FakeResponse(200, ["not", "a", "dict"]))
    resp = client.post("/getQuestions", json={})

    assert resp.status_code == 503
    assert resp.get_json() == {"error": "cardbox unavailable"}


def test_cardbox_401_still_propagates(client, monkeypatch):
    install(monkeypatch, FakeResponse(401, {"error": "Unauthorized"}))
    resp = client.post("/getQuestions", json={})

    assert resp.status_code == 401
    assert resp.get_json() == {"error": "Unauthorized"}


def test_cardbox_success_is_passed_through(client, monkeypatch):
    calls = install(monkeypatch, FakeResponse(200, {
        "questions": [], "eof": False,
    }))
    resp = client.post("/getQuestions", json={})

    assert resp.status_code == 200
    assert resp.get_json() == {"questions": [], "eof": False}
    assert calls[0]["url"] == "http://cardbox:5000/getQuestions"
    assert isinstance(calls[0]["timeout"], (int, float))
