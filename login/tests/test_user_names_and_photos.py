"""Attribution tests for /getUserNamesAndPhotos empty-list warnings (#856)."""

from login import app
from helpers import TEST_UUID


def capture_warnings(monkeypatch):
    warnings = []

    def record(message, *args, **kwargs):
        warnings.append(message % args if args else message)

    monkeypatch.setattr(app.logger, "warning", record)
    return warnings


def test_empty_user_list_warns_with_attribution_and_returns_empty(client,
                                                                  monkeypatch):
    warnings = capture_warnings(monkeypatch)

    response = client.post(
        "/getUserNamesAndPhotos",
        json={"userList": []},
        headers={
            "User-Agent": "test-agent/1.0",
            "X-Caller-Service": "sloth",
            "Authorization": "Bearer super-secret-token",
        },
    )

    assert response.status_code == 200
    assert response.get_json() == []
    assert len(warnings) == 1
    warning = warnings[0]
    assert f"user={TEST_UUID}" in warning
    assert "ua=test-agent/1.0" in warning
    assert "caller=sloth" in warning
    assert "test-token" not in warning
    assert "Bearer" not in warning


def test_empty_user_list_defaults_unknown_caller(client, monkeypatch):
    warnings = capture_warnings(monkeypatch)

    response = client.post("/getUserNamesAndPhotos", json={"userList": []})

    assert response.status_code == 200
    assert response.get_json() == []
    assert len(warnings) == 1
    assert "caller=unknown" in warnings[0]
