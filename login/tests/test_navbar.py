'''Navbar entries that are no longer new (Alphashark release prep).'''
from login import views


def test_cardbox_invaders_is_no_longer_marked_new():
    html = views.getNavbar()
    invaders = [line for line in html.splitlines() if 'Cardbox Invaders' in line]
    assert len(invaders) == 1
    assert 'NEW!' not in invaders[0]
