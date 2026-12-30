"""Tests for concurrent /slothComplete requests with the same token (#627)."""

import time

import MySQLdb
import pytest
from flask import g

from sloth import app, views

ACTIVE = {"userid": "u1", "alphagram": "AEINRST", "lex": "CSW24"}
COMPLETED = {
    "userid": "u1", "alphagram": "AEINRST", "lex": "CSW24",
    "time_taken": 42, "correct": 100, "accuracy": 100,
}


class FakeDb:
    """Connection and cursor whose INSERT fails, as if another request won the race."""

    def __init__(self, completed):
        self.completed = completed
        self.rolled_back = False
        self.statements = []
        self.result = None

    def execute(self, query, params):
        statement = " ".join(query.split())
        self.statements.append(statement)
        if statement.startswith("INSERT INTO sloth_completed"):
            raise MySQLdb.IntegrityError(1062, "Duplicate entry 't1' for key 'uq_token'")
        if "FROM sloth_active" in statement:
            self.result = {**ACTIVE, "start_time": time.time() - 42}
        else:
            # The other request's row is only visible after the rollback ended
            # this transaction's snapshot.
            self.result = self.completed if self.rolled_back else None

    def fetchone(self):
        return self.result

    def rollback(self):
        self.rolled_back = True


@pytest.fixture
def complete(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("the request that recorded the game announces it")

    monkeypatch.setattr(views, "_submit_record_chat", fail)

    def run(db):
        body = {"token": "t1", "correct": 100, "accuracy": 100}
        with app.test_request_context("/slothComplete", method="POST", json=body):
            g.uuid = "u1"
            g.con = g.cur = db
            return app.make_response(views.complete_game())

    return run


def test_lost_race_returns_the_recorded_game(complete):
    db = FakeDb(COMPLETED)
    response = complete(db)
    assert response.status_code == 200
    assert response.get_json() == {"status": "game_completed", "chat_sent": False, "time_taken": 42}
    assert not any(s.startswith("DELETE") for s in db.statements)


def test_other_integrity_errors_are_not_reported_as_success(complete):
    response = complete(FakeDb(None))
    assert response.status_code == 500
