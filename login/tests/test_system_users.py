'''System chat users resolve without hitting Keycloak (#879).'''


def test_get_user_names_and_photos_system_users(client, monkeypatch):
    calls = []

    class FakeKeycloakAdmin:
        def get_user(self, uuid):
            calls.append(uuid)
            raise AssertionError("system users must not look up Keycloak users")

    monkeypatch.setattr('login.views.getKeycloakAdmin', lambda: FakeKeycloakAdmin())

    response = client.post('/getUserNamesAndPhotos', json={'userList': ['0', '1', '2', '3']})
    assert calls == []
    assert response.status_code == 200

    users = {row['userid']: row for row in response.get_json()}
    assert users['0']['name'] == 'Xerafin'
    assert users['0']['photo'] == 'images/xerafin2.png'
    assert users['1']['name'] == 'Subword Sloth'
    assert users['1']['photo'] == 'images/sloth.png'
    assert users['2']['name'] == 'Cardbox Invaders'
    assert users['2']['photo'] == 'images/cardboxInvaders.png'
    assert users['3']['name'] == 'Alphashark'
    assert users['3']['photo'] == 'images/alphashark/shark.png'
    for row in users.values():
        assert row['countryId'] == 0
