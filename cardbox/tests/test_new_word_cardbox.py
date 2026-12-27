"""Tests for the per-user newWordCardbox starting-box preference (#850)."""
import pytest

import helpers

from cardbox import views


BASE = 1_700_000_000
DAY = 86400


def row_for(con, alpha):
    return con.execute(
        "select difficulty, cardbox, next_scheduled from questions "
        "where question = ?", (alpha,)).fetchone()


def test_clamp_new_word_cardbox():
    assert views._clampNewWordCardbox(0) == 0
    assert views._clampNewWordCardbox("5") == 5
    assert views._clampNewWordCardbox(["7"]) == 7
    assert views._clampNewWordCardbox(99) == 12
    assert views._clampNewWordCardbox(-3) == 0
    assert views._clampNewWordCardbox("bogus") == 0
    assert views._clampNewWordCardbox(None) == 0


def test_add_word_default_pref_is_unchanged(clock):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)

    with helpers.request_for(con, new_word_cardbox=0):
        assert views._add_word("ABC")

    assert row_for(con, "ABC") == (-1, 0, BASE)


def test_add_word_uses_starting_cardbox(clock):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)

    with helpers.request_for(con, new_word_cardbox=5):
        assert views._add_word("ABC")

    assert row_for(con, "ABC") == (5, 5, BASE)


def test_add_word_clamps_out_of_range_pref(clock):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)

    with helpers.request_for(con, new_word_cardbox=99):
        assert views._add_word("ABC")

    assert row_for(con, "ABC") == (5, 12, BASE)


def test_add_words_uses_starting_cardbox_for_both_sources(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE, next_added=("QUEUED",))
    monkeypatch.setattr(views, "_get_from_study_order", lambda needed: ["STUDY"])

    with helpers.request_for(con, new_word_cardbox=5):
        views.addWords(2)

    assert row_for(con, "QUEUED") == (5, 5, BASE)
    assert row_for(con, "STUDY") == (5, 5, BASE)


@pytest.mark.parametrize("closet,elapsed", [(10, 0), (5, 10)])
def test_new_word_survives_sweep_and_is_served_next(clock, monkeypatch,
                                                    closet, elapsed):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)
    monkeypatch.setattr(views, "getManyAnagrams",
                        lambda alphas: {alpha: [alpha.lower()] for alpha in alphas})

    with helpers.request_for(con, closet=closet, new_word_cardbox=5):
        views._add_word("ABC")
        clock.now = BASE + elapsed
        views.newQuiz()
        quiz = views.getQuestionsFromCardbox(1, 0, None, False, False)

    assert row_for(con, "ABC") == (5, 5, BASE)
    assert quiz == {"ABC": ["abc"]}


def test_add_question_endpoint_uses_starting_box(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)
    monkeypatch.setattr(views, "getAnagrams", lambda alpha: [alpha.lower()])

    with helpers.request_for(con, new_word_cardbox=5,
                             path="/addQuestionToCardbox",
                             json={"question": "ABC"}):
        resp = views.addQuestionToCardbox()

    assert resp.get_json()["status"] == "success"
    assert row_for(con, "ABC") == (5, 5, BASE)


def test_add_question_endpoint_preserves_pref_zero_behavior(clock,
                                                            monkeypatch):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)
    monkeypatch.setattr(views, "getAnagrams", lambda alpha: [alpha.lower()])

    with helpers.request_for(con, new_word_cardbox=0,
                             path="/addQuestionToCardbox",
                             json={"question": "ABC"}):
        resp = views.addQuestionToCardbox()

    assert resp.get_json()["status"] == "success"
    difficulty, cardbox, next_scheduled = row_for(con, "ABC")
    assert difficulty == 4
    assert cardbox == 0
    assert BASE + 0.5 * DAY <= next_scheduled <= BASE + 1.3 * DAY


def test_add_question_endpoint_rejects_invalid_alphagram(clock, monkeypatch):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)
    monkeypatch.setattr(views, "getAnagrams", lambda alpha: [])

    with helpers.request_for(con, new_word_cardbox=5,
                             path="/addQuestionToCardbox",
                             json={"question": "NOTAWORD"}):
        resp = views.addQuestionToCardbox()

    assert resp.get_json()["status"] == "invalid alphagram"
    assert row_for(con, "NOTAWORD") is None


def test_correct_advances_starting_box_to_next_box(clock):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)

    with helpers.request_for(con, sched_version=0, new_word_cardbox=5):
        views._add_word("ABC")
        clock.now = BASE + 100
        views.correct("ABC")

    difficulty, cardbox, next_scheduled = row_for(con, "ABC")
    assert difficulty == 4
    assert cardbox == 6
    assert BASE + 100 + 50 * DAY <= next_scheduled <= BASE + 100 + 70 * DAY


@pytest.mark.parametrize("sched_version,start_box,expected_box", [
    (0, 5, 0),
    (1, 5, 0),
    (3, 5, 0),
    (1, 10, 2),
    (3, 10, 2),
    (0, 10, 0),
])
def test_wrong_preserves_existing_box_demotion_rules(clock, sched_version,
                                                      start_box, expected_box):
    clock.now = BASE
    con = helpers.make_db([], cleared_until=BASE)

    with helpers.request_for(con, sched_version=sched_version,
                             new_word_cardbox=start_box):
        views._add_word("ABC")
        clock.now = BASE + 100
        views.wrong("ABC")

    difficulty, cardbox, _ = row_for(con, "ABC")
    assert difficulty == 4
    assert cardbox == expected_box
