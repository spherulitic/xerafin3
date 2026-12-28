"""Regression tests for the /getRankings hardening (#791).

No MySQL and no login service: ``runQuery`` is replaced per class with canned
rows keyed on the query shape, and ``getUserData`` is replaced with the records
``login:getUserNamesAndPhotos`` actually returns for deleted users (no
``countryId`` key).

The three cases here are the ones that used to raise, in the same endpoint as
the #650/#660 health tickets:

- ``SlothRankings`` indexed ``user_info["countryId"]`` directly.
- ``Rankings`` left ``self.period`` unset for an unrecognized timeframe.
- ``Metaranks`` indexed ``rankData[0]`` on an empty page.
"""
import datetime

import pytest
from flask import g

from stats import app, views

MY_UUID = "my-uuid"


@pytest.fixture
def identity():
    """A request identity, as before_request would install it."""
    with app.app_context():
        g.uuid = MY_UUID
        g.name = "Me Myself"
        g.photo = "images/me.png"
        g.countryId = 44
        yield


def fake_run(results):
    """Return a runQuery stand-in that answers by SQL substring.

    ``results`` is an ordered list of (substring, rows); the first match wins.
    """
    def run(self):
        sql = " ".join(self.query.split())
        for needle, rows in results:
            if needle in sql:
                return list(rows)
        raise AssertionError(f"unexpected query: {sql}")
    return run


def test_rankings_falls_back_to_today_for_unknown_timeframe(monkeypatch, identity):
    """A bogus timeframe used to leave self.period unset -> AttributeError."""
    monkeypatch.setattr(views.Rankings, "runQuery", fake_run([
        ("COUNT(DISTINCT userid)", [(1,)]),
        ("WHERE userid=", []),
        ("LIMIT", [(3, MY_UUID)]),
        ("FROM leaderboard", [(3, MY_UUID)]),
    ]))
    monkeypatch.setattr(views, "getUserData", lambda uuids: [])

    rank = views.Rankings({"timeframe": "fortnight"})

    assert rank.period == "today"
    assert rank.getRankings()["period"] == "today"


def test_sloth_rankings_tolerates_user_without_country_id(monkeypatch, identity):
    """login's not-found branch omits countryId; a direct index used to 500."""
    monkeypatch.setattr(views.SlothRankings, "runQuery", fake_run([
        ("COUNT(DISTINCT userid)", [(1,)]),
        ("WHERE userid=", []),
        ("LIMIT", [(5, "ghost-uuid")]),
        ("FROM sloth_completed", [(5, MY_UUID)]),
    ]))
    monkeypatch.setattr(views, "getUserData", lambda uuids: [
        {"userid": "ghost-uuid",
         "name": "Unknown User",
         "photo": "images/unknown_player.gif"}])

    rankings = views.SlothRankings({"view": "SL"}).getRankings()["rankings"]

    assert rankings[0]["rank"] == 1
    assert rankings[0]["countryId"] == 0
    assert rankings[0]["users"][0]["name"] == "Unknown User"


def test_metaranks_handles_empty_page_with_user_present(monkeypatch, identity):
    """An empty page for a ranked user used to index rankData[0] -> IndexError."""
    today = datetime.date.today()
    monkeypatch.setattr(views.Metaranks, "runQuery", fake_run([
        ("SELECT COUNT(userid) FROM", [(30,)]),
        ("SELECT rnk, date FROM", [(1, today)]),
        ("WHERE userid=", [(5, today, MY_UUID)]),
        ("LIMIT", []),
    ]))
    monkeypatch.setattr(views, "getUserData", lambda uuids: [])

    rankings = views.Metaranks({}).getRankings()["rankings"]

    assert len(rankings) == 1
    assert rankings[0]["rank"] == 1
    assert rankings[0]["isMe"] is True


def recording_run(responses):
    """Like fake_run, but also returns the SQL text that was executed."""
    executed = []

    def run(self):
        sql = " ".join(self.query.split())
        executed.append(sql)
        for needle, rows in responses:
            if needle in sql:
                return list(rows)
        raise AssertionError(f"unexpected query: {sql}")

    return run, executed


def test_rankings_finduser_ranks_in_sql(monkeypatch, identity):
    """#100: the user's rank comes from one SQL row, not a Python scan."""
    run, executed = recording_run([
        ("COUNT(DISTINCT userid)", [(5,)]),
        ("ROW_NUMBER() OVER", [(3,)]),
        ("LIMIT", [(10, MY_UUID)]),
    ])
    monkeypatch.setattr(views.Rankings, "runQuery", run)
    monkeypatch.setattr(views, "getUserData", lambda uuids: [])

    rank = views.Rankings({"timeframe": "today"})

    assert rank.userRank == 3
    assert rank.getRankings()["myRank"] == 3
    find_sql = next(sql for sql in executed if "ROW_NUMBER() OVER" in sql)
    assert "WHERE userid='my-uuid'" in find_sql
    assert "ORDER BY SUM(questionsAnswered) DESC, userid ASC" in find_sql


def test_rankings_absent_user_has_rank_minus_one(monkeypatch, identity):
    run, _ = recording_run([
        ("COUNT(DISTINCT userid)", [(5,)]),
        ("ROW_NUMBER() OVER", []),
        ("LIMIT", []),
    ])
    monkeypatch.setattr(views.Rankings, "runQuery", run)
    monkeypatch.setattr(views, "getUserData", lambda uuids: [])

    rank = views.Rankings({"timeframe": "today"})

    assert rank.userRank == -1
    assert rank.getRankings()["myRank"] == -1


def test_rankings_page_breaks_ties_deterministically(monkeypatch, identity):
    run, executed = recording_run([
        ("COUNT(DISTINCT userid)", [(5,)]),
        ("ROW_NUMBER() OVER", [(1,)]),
        ("LIMIT", [(10, MY_UUID)]),
    ])
    monkeypatch.setattr(views.Rankings, "runQuery", run)
    monkeypatch.setattr(views, "getUserData", lambda uuids: [])

    views.Rankings({"timeframe": "today"})

    page_sql = next(sql for sql in executed
                    if "LIMIT" in sql and "ROW_NUMBER" not in sql)
    assert "ORDER BY total DESC, userid ASC" in page_sql


def test_sloth_rankings_finduser_ranks_in_sql(monkeypatch, identity):
    run, executed = recording_run([
        ("COUNT(DISTINCT userid)", [(5,)]),
        ("ROW_NUMBER() OVER", [(7,)]),
        ("LIMIT", [(4, MY_UUID)]),
    ])
    monkeypatch.setattr(views.SlothRankings, "runQuery", run)
    monkeypatch.setattr(views, "getUserData", lambda uuids: [])

    rank = views.SlothRankings({"timeframe": "today", "type": "unique"})

    assert rank.userRank == 7
    find_sql = next(sql for sql in executed if "ROW_NUMBER() OVER" in sql)
    assert "WHERE userid='my-uuid'" in find_sql
    assert "ORDER BY COUNT(DISTINCT alphagram) DESC, userid ASC" in find_sql


def test_metaranks_finduser_ranks_in_sql(monkeypatch, identity):
    today = datetime.date.today()
    run, executed = recording_run([
        ("SELECT COUNT(userid) FROM", [(30,)]),
        ("SELECT rnk, date FROM", [(4, today)]),
        ("LIMIT", [(5, today, MY_UUID)]),
        ("WHERE userid=", [(5, today, MY_UUID)]),
    ])
    monkeypatch.setattr(views.Metaranks, "runQuery", run)
    monkeypatch.setattr(views.Metaranks, "compareDateWithCurrent",
                        lambda self, d: True)
    monkeypatch.setattr(views, "getUserData", lambda uuids: [])

    rank = views.Metaranks({"timeframe": "yearly"})

    assert rank.userRank == 4
    assert rank.currentRank == 4
    find_sql = next(sql for sql in executed if "SELECT rnk, date FROM" in sql)
    assert "ORDER BY total DESC, date ASC, userid ASC" in find_sql
    assert "WHERE userid='my-uuid'" in find_sql


@pytest.mark.parametrize("weekday", range(7))
def test_metaranks_weekday_compare_accepts_date_and_datetime(weekday):
    """#946: weekday rows arrive from MySQL as date; Tuesday used to raise."""
    today = datetime.date.today()
    row_date = today - datetime.timedelta(days=(today.weekday() - weekday) % 7)
    rank = object.__new__(views.Metaranks)
    rank.period = views.DAYS[weekday]

    assert rank.compareDateWithCurrent(row_date) == (row_date == today)
    assert rank.compareDateWithCurrent(
        datetime.datetime.combine(row_date, datetime.time(9, 30))
    ) == (row_date == today)


def test_metaranks_daily_compare_accepts_datetime():
    """A datetime input should not be compared directly against a date."""
    today = datetime.date.today()
    noon = datetime.datetime.combine(today, datetime.time(12))
    rank = object.__new__(views.Metaranks)
    rank.period = "daily"

    assert rank.compareDateWithCurrent(noon) is True
    assert rank.compareDateWithCurrent(noon - datetime.timedelta(days=1)) is False


def test_metaranks_tuesday_rankings_accept_tuesday_date(monkeypatch, identity):
    """#946: a Tuesday row from MySQL is a date, not a datetime."""
    tuesday = datetime.date(2026, 12, 22)
    run, _ = recording_run([
        ("SELECT COUNT(userid) FROM", [(30,)]),
        ("SELECT rnk, date FROM", [(1, tuesday)]),
        ("LIMIT", [(5, tuesday, MY_UUID)]),
    ])
    monkeypatch.setattr(views.Metaranks, "runQuery", run)
    monkeypatch.setattr(views, "getUserData", lambda uuids: [])

    rankings = views.Metaranks({"timeframe": "tuesday", "displayType": 2}).getRankings()

    assert rankings["period"] == "tuesday"
    assert rankings["myRank"] == 1
    assert rankings["rankings"][0]["date"] == "22 Dec 2026"
