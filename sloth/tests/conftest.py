"""Fixtures for the sloth service tests.

Make the service package importable when tests are run from sloth/.
"""
import os
import sys

_SERVICE_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _SERVICE_ROOT not in sys.path:
    sys.path.insert(0, _SERVICE_ROOT)
