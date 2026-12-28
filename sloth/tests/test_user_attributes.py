"""Tests for sloth's login-service lookups (#856)."""

from flask import g

from sloth import app, views


class FakeResponse:
    def __init__(self, payload):
        self.status_code = 200
        self._payload = payload

    def json(self):
        return self._payload


def test_get_user_attributes_empty_list_makes_no_http_call(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("empty user list must not call login")

    monkeypatch.setattr(views.requests, "post", fail)
    with app.app_context():
        g.headers = {
            "Accept": "application/json",
            "Authorization": "Bearer test-token",
        }
        assert views.getUserAttributes([]) == []


def test_get_user_attributes_tags_caller_without_mutating_headers(monkeypatch):
    calls = []

    def fake_post(url, **kwargs):
        calls.append((url, kwargs))
        return FakeResponse([{"userid": "u1"}])

    monkeypatch.setattr(views.requests, "post", fake_post)
    with app.app_context():
        g.headers = {
            "Accept": "application/json",
            "Authorization": "Bearer test-token",
        }
        assert views.getUserAttributes(["u1"]) == [{"userid": "u1"}]
        assert g.headers == {
            "Accept": "application/json",
            "Authorization": "Bearer test-token",
        }

    assert len(calls) == 1
    url, kwargs = calls[0]
    assert url == "http://login:5000/getUserNamesAndPhotos"
    assert kwargs["headers"] == {
        "Accept": "application/json",
        "Authorization": "Bearer test-token",
        "X-Caller-Service": "sloth",
    }
    assert kwargs["json"] == {"userList": ["u1"]}
