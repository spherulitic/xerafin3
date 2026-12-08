"""On-demand blank (``?``) drills from Basic Quiz (issue #811).

The source alphagram stays untouched: the server derives one blank key, serves
a single ephemeral question and the answer submission never records quiz or
cardbox progress.
"""
from quiz import views

from helpers import FakeResponse, RoutedShim, statements_containing

SOURCE = "AEINRT"
# Candidate keys for SOURCE, one per distinct letter, in removed-letter order.
CANDIDATES = ["EINRT?", "AINRT?", "AENRT?", "AEIRT?", "AEINT?", "AEINR?"]


def words(prefix, count):
    return [f"{prefix}{index}" for index in range(count)]


def anagrams():
    """Source has two answers; three candidates beat it, one exceeds the cap."""
    data = {SOURCE: words("SRC", 2)}
    data["EINRT?"] = words("EIN", 2)       # identical set -> not acceptable
    data["AINRT?"] = words("AIN", 5)
    data["AENRT?"] = words("AEN", 4)
    data["AEIRT?"] = words("AEI", 3)
    data["AEINT?"] = words("AEINT", views.BLANK_DRILL_MAX_ANSWERS + 5)
    data["AEINR?"] = words("AEINR", 1)     # fewer -> not acceptable
    return data


WORD_INFO = {
    "definition": "", "front_hooks": "", "back_hooks": "", "lexicon_symbols": "",
}


def shim_for(anagram_data, with_words=True):
    routes = {
        "http://lexicon:5000/getManyAnagrams": FakeResponse(200, anagram_data),
    }
    if with_words:
        routes["http://lexicon:5000/getWordInfo"] = FakeResponse(200, WORD_INFO)
        routes["http://lexicon:5000/getDots"] = FakeResponse(200, [False, False])
    return RoutedShim(routes)


def drill(client, alpha=SOURCE, blank=True):
    return client.post("/getQuestions", json={
        "isCardbox": False, "alpha": alpha, "blank": blank})


def cardbox_urls(shim):
    return [call["url"] for call in shim.calls if "cardbox" in call["url"]]


# --- candidate selection -------------------------------------------------

def test_choices_are_random_among_acceptable_candidates(monkeypatch):
    monkeypatch.setattr(views, "_get_many_anagrams", lambda keys: anagrams())

    first = views._choose_blank_question(SOURCE, choice=lambda items: items[0])
    last = views._choose_blank_question(SOURCE, choice=lambda items: items[-1])

    assert first[0] == "AINRT?"
    assert last[0] == "AEIRT?"
    assert first[0] != last[0]


def test_candidate_over_the_answer_cap_is_excluded(monkeypatch):
    data = {SOURCE: words("SRC", 2), "AEINT?": words("BIG", 21)}
    monkeypatch.setattr(views, "_get_many_anagrams", lambda keys: data)

    key, answers, reason = views._choose_blank_question(
        SOURCE, choice=lambda items: items[0])

    assert key is None and answers is None
    assert "20" in reason


def test_no_extra_answers_returns_a_reason(monkeypatch):
    data = {SOURCE: words("SRC", 2)}
    for key in CANDIDATES:
        data[key] = words("SAME", 2)
    monkeypatch.setattr(views, "_get_many_anagrams", lambda keys: data)

    key, answers, reason = views._choose_blank_question(
        SOURCE, choice=lambda items: items[0])

    assert key is None and answers is None
    assert "more answers" in reason


def test_candidate_construction_dedupes_repeated_letters():
    candidates = views._blank_candidates("AAB")
    assert [key for _, _, key in candidates] == ["AB?", "AA?"]


# --- route ---------------------------------------------------------------

def test_blank_drill_serves_one_ephemeral_question(client, db, monkeypatch):
    shim = shim_for(anagrams())
    monkeypatch.setattr(views, "requests", shim)
    monkeypatch.setattr(views.random, "choice", lambda items: items[0])

    resp = drill(client)

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["questions"][0]["alpha"] == "AINRT?"
    assert body["questions"][0]["answers"] == anagrams()["AINRT?"]
    assert set(body["questions"][0]["words"]) == set(anagrams()["AINRT?"])
    assert body["questions"][0]["ephemeral"] is True
    assert body["questions"][0]["quizid"] == -1
    assert "eof" not in body
    assert cardbox_urls(shim) == []
    assert statements_containing(db, "update quiz_user_detail") == []

    lookups = [call for call in shim.calls
               if call["url"].endswith("/getManyAnagrams")]
    assert len(lookups) == 1
    assert lookups[0]["json"]["alphagrams"][0] == SOURCE


def test_blank_drill_randomises_between_calls(client, db, monkeypatch):
    shim = shim_for(anagrams())
    monkeypatch.setattr(views, "requests", shim)
    picks = iter(["AINRT?", "AEIRT?"])
    monkeypatch.setattr(views.random, "choice", lambda items: next(picks))

    first = drill(client).get_json()["questions"][0]["alpha"]
    second = drill(client).get_json()["questions"][0]["alpha"]

    assert first == "AINRT?"
    assert second == "AEIRT?"


def test_blank_drill_without_extras_serves_nothing(client, db, monkeypatch):
    data = {SOURCE: words("SRC", 2)}
    for key in CANDIDATES:
        data[key] = words("SAME", 2)
    shim = shim_for(data, with_words=False)
    monkeypatch.setattr(views, "requests", shim)

    resp = drill(client)

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["questions"] == []
    assert body["blank"]["status"] == "none"
    assert "more answers" in body["blank"]["reason"]
    assert all(call["url"].endswith("/getManyAnagrams") for call in shim.calls)
    assert statements_containing(db, "update quiz_user_detail") == []


def test_fifteen_letter_alphagram_is_supported(client, db, monkeypatch):
    alpha = "ABCDEFGHIJKLMNO"
    blank = "BCDEFGHIJKLMNO?"
    shim = shim_for({alpha: [], blank: ["ANSWER"]})
    monkeypatch.setattr(views, "requests", shim)
    monkeypatch.setattr(views.random, "choice", lambda items: items[0])

    resp = drill(client, alpha)

    assert resp.status_code == 200
    question = resp.get_json()["questions"][0]
    assert question["alpha"] == blank
    assert len(question["alpha"]) == 15


def test_over_long_alphagram_is_refused_without_a_lookup(client, db):
    resp = drill(client, "ABCDEFGHIJKLMNOP")

    assert resp.status_code == 200
    body = resp.get_json()
    assert body["questions"] == []
    assert "longer than 15 letters" in body["blank"]["reason"]


def test_blank_request_rejects_a_key_that_already_has_a_blank(client, db):
    resp = drill(client, "AAIINR?")
    assert resp.status_code == 400


def test_blank_request_rejects_non_canonical_keys(client, db):
    for alpha in ["aeinrt", "AEITN", "AEINRTX?", "AE1INRT"]:
        assert drill(client, alpha).status_code == 400


def test_exact_alpha_request_serves_one_question(client, db, monkeypatch):
    shim = shim_for({"AAIINR?": ["ANTIAIR", "DIARIAN"]})
    monkeypatch.setattr(views, "requests", shim)

    resp = drill(client, "AAIINR?", blank=False)

    assert resp.status_code == 200
    question = resp.get_json()["questions"][0]
    assert question["alpha"] == "AAIINR?"
    assert question["answers"] == ["ANTIAIR", "DIARIAN"]
    assert question["ephemeral"] is True
    assert question["quizid"] == -1
    assert cardbox_urls(shim) == []
    assert statements_containing(db, "update quiz_user_detail") == []


def test_ephemeral_blank_submission_writes_no_progress(client, db, monkeypatch):
    shim = RoutedShim({
        "http://cardbox:5000/getCardboxScore": FakeResponse(200, {"score": 3}),
    })
    monkeypatch.setattr(views, "requests", shim)

    resp = client.post("/submitQuestion", json={
        "question": "AINRT?", "correct": True, "quizid": -1,
        "incrementQ": False})

    assert resp.status_code == 200
    assert statements_containing(db, "quiz_user_detail") == []
    assert cardbox_urls(shim) == ["http://cardbox:5000/getCardboxScore"]
