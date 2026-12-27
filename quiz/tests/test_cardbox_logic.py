"""Pure cardbox reschedule decisions shared by quiz modes."""
from quiz.cardbox_logic import choose_cardbox_action


def test_not_in_cardbox_is_never_rescheduled():
    assert choose_cardbox_action(True, False, False, False) == "none"
    assert choose_cardbox_action(False, False, False, False) == "none"


def test_correct_due_word_advances():
    assert choose_cardbox_action(True, True, False, True) == "advance"


def test_correct_not_due_word_restores_only_when_previously_answered():
    assert choose_cardbox_action(True, False, False, True) == "none"
    assert choose_cardbox_action(True, False, True, True) == "restore"


def test_wrong_in_cardbox_word_demotes_even_when_not_due():
    assert choose_cardbox_action(False, True, False, True) == "demote"
    assert choose_cardbox_action(False, False, False, True) == "demote"
