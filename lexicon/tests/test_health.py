"""Tests for the unauthenticated /health route and the auth guard.

These deliberately avoid the ``make_client`` fixture: it replaces the real
``before_request`` hook, which would hide whether /health is actually public.
"""

from lexicon import app, views


def test_health_is_public_without_keycloak(monkeypatch):
    def fail():
        raise AssertionError("/health must not fetch the Keycloak public key")

    monkeypatch.setattr(views, "get_public_key", fail)

    response = app.test_client().get("/health")

    assert response.status_code == 200
    assert response.get_json() == {"status": "ok"}


def test_other_routes_still_require_a_token(monkeypatch):
    monkeypatch.setattr(views, "get_public_key", lambda: "unused-public-key")

    response = app.test_client().get("/")

    assert response.status_code == 401
    assert response.get_json() == {"error": "Authorization header missing"}
