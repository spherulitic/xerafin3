"""Podman healthcheck for the lexicon service's /health route."""
import sys
import urllib.error
import urllib.request


def main():
    try:
        with urllib.request.urlopen(
            "http://127.0.0.1:5000/health", timeout=3
        ) as response:
            return 0 if response.status == 200 else 1
    except (urllib.error.URLError, OSError):
        return 1


if __name__ == "__main__":
    sys.exit(main())
