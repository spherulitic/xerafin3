"""Tests for cardbox preference writes in the login service (#850)."""
import pytest

from login import views
from helpers import TEST_UUID


class FakeKeycloakAdmin:
    def __init__(self, attributes=None):
        self.user = {"attributes": dict(attributes or {})}
        self.updated = None

    def get_user(self, uuid):
        assert uuid == TEST_UUID
        return self.user

    def update_user(self, uuid, user):
        assert uuid == TEST_UUID
        self.updated = user
        return {}


def install_admin(monkeypatch, attributes=None):
    admin = FakeKeycloakAdmin(attributes)
    monkeypatch.setattr(views, "getKeycloakAdmin", lambda: admin)
    return admin


def test_create_cardbox_prefs_includes_new_word_cardbox_default(client,
                                                                 monkeypatch):
    admin = install_admin(monkeypatch)

    resp = client.post("/createCardboxPrefs", json=["newWordCardbox"])

    assert resp.status_code == 200
    assert admin.updated["attributes"]["newWordCardbox"] == ["0"]


def test_set_cardbox_prefs_writes_new_word_cardbox(client, monkeypatch):
    admin = install_admin(monkeypatch, {"closet": ["20"]})

    resp = client.post("/setCardboxPrefs", json={"newWordCardbox": "5"})

    assert resp.status_code == 200
    assert admin.updated["attributes"]["newWordCardbox"] == ["5"]


@pytest.mark.parametrize("sent,stored", [
    ("12", "12"),
    ("99", "12"),
    ("-1", "0"),
    ("bogus", "0"),
])
def test_set_cardbox_prefs_clamps_new_word_cardbox(client, monkeypatch,
                                                    sent, stored):
    admin = install_admin(monkeypatch)

    resp = client.post("/setCardboxPrefs", json={"newWordCardbox": sent})

    assert resp.status_code == 200
    assert admin.updated["attributes"]["newWordCardbox"] == [stored]
