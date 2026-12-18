# AGENTS.md

Xerafin is a word-study/anagramming web app for word gamers. v3 is a microservice rewrite; pushes to `main` run the test gate, then rebuild changed containers and redeploy to prod when needed.

## Architecture

- **Monorepo of independently-deployed containers**, one top-level dir per service. CI builds only the dirs changed on `main` (canonical built-container list in `versions.json`). Keep each service self-contained in its own dir.
- **Flask microservices** (Python 3.15, gunicorn, port 5000): `cardbox`, `lexicon`, `login`, `quiz`, `sloth`, `stats`. `chat/` is a **Go 1.27 service** (`chat/cmd`, `chat/internal`), not Flask.
- **`frontend/`**: nginx serving a vanilla JS/jQuery Bootstrap SPA (`frontend/html/`) and reverse-proxying every API route. Adding a backend endpoint requires a matching `location` block in `frontend/locations.conf` (included by both `default.conf.dev` and `default.conf.prod`); otherwise it 404s behind nginx.
- **Keycloak** is the IdP; realm `Xerafin`, client `x-client`. Services verify JWTs against the realm public key at `http://keycloak:8080/realms/Xerafin`; `login` uses the Keycloak admin API.
- **Data stores**: MongoDB runs as its own `lexicon-db` container (`deploy/lexicon-db.container`, config in `lexicon-db/`), populated at startup by `lexicon-loader` from `/var/lib/xerafin/word-data`. MySQL holds one database per service (`chat`, `login`, `quiz`, `stats`, `sloth`, plus `keycloak_db`); schemas live in `mysql/`. Live schema/reference-data changes go in `mysql/migrations/` (idempotent, applied by hand, not run by CI — see its README).
- Services reach each other by container name on the `systemd-xerafin` network (e.g. `http://keycloak:8080`, `http://chat:5000`). Dev MySQL host is `host.docker.internal`.
- `lex_update/` is a local-only dictionary-update utility (not deployed); `migration/` is a one-off container with no `[Install]` section. `cron/` is part of `xerafin.target`, and `lexicon-loader/` is a oneshot tied to `lexicon-db.service` (`PartOf`/`WantedBy`), so it runs with `lexicon-db`.

## Build & deploy

- Pushing/merging to `main` triggers `.github/workflows/build-and-push-docker.yml`. The reusable test workflow (`.github/workflows/tests.yml`) gates it first; a failing suite blocks build/push/deploy. It builds changed containers, increments `versions.json`, pushes `spherulitic/x-*` images to DockerHub, opens a version-update PR, and deploys to prod when needed. Deploys happen only when an image changed or `deploy/`, `lexicon-db/`, or `.github/scripts/` changed; docs/mysql/workflow-only pushes don't deploy. Deploy is refused while an open `version-update-*` PR exists. **Do not hand-edit `versions.json`** — CI owns it.
- `tests.yml` also runs on pull requests; branch protection uses its stable `tests-required` check.
- Each container builds from its dir's `Dockerfile` (`keycloak` uses `Dockerfile.prod`; `lexicon-db` uses the upstream `mongo:7-jammy` image and isn't built or versioned). The frontend takes `--build-arg NGINX_ENV=dev|prod` and `KEYCLOAK_URL`; the `__KEYCLOAK_URL__` placeholder in `index.htm` is sed-replaced at build time.
- Prod runs containers as systemd user services via Podman quadlets (`deploy/*.container`). Committed files use `Image=x-*:latest` and local dev paths; `.github/scripts/prod-deploy.sh` rewrites image refs to `docker.io/spherulitic/...`, swaps in LetsEncrypt certs, and fixes the crun runtime path on the server. It restarts only changed units, health-checks changed services, and prunes unused images. Don't be misled by the committed `:latest` tags.

## Local dev

- No docker-compose. Credentials live in root `.env` and `config/*.env` (both gitignored); containers run as `deploy/*.container` quadlets. Build images locally as `x-<name>:latest`, e.g. `podman build --build-arg NGINX_ENV=dev -t x-frontend:latest frontend`. **Use `podman`, not `docker`**, for local container work (docker generally works too, but podman matches prod).
- **Tests**: pytest suites in `cardbox/tests`, `lexicon/tests`, `login/tests`, `quiz/tests`, `stats/tests` (install `requirements-test.txt`; tests and test deps are excluded from images), Go tests in `chat` (`go test ./...`), and JS tests in `frontend/js-tests` (`npm test`, Node 22). CI builds each Python service image and runs its tests mounted against `/app`. `e2e/` is a local-only Playwright check against the dev stack, not wired into CI — see `e2e/README.md`. Also verify by building/running the container and exercising endpoints.

## Lint & conventions

- `pre-commit` runs: trailing-whitespace, end-of-file-fixer, check-yaml, check-added-large-files, pylint (`.pylintrc`, `fail-under=9.5`), and trufflehog (docker, commit stage). Note `.pre-commit-config.yaml` hardcodes the absolute rcfile path `/home/spherulitic/xerafin3/.pylintrc`.
- **pylint is broken locally**: the hook fails on every file (runtime deps like `dawg_python` aren't installed, so the score collapses below 9.5 even for untouched code). Commit with `git commit --no-verify` to bypass. Fixing this (e.g. a formatter like black instead of pylint) is a known TODO.
- Branch names are issue-number-prefixed (e.g. `174-photo-upload-capability`); commits use conventional prefixes (`feat:`, `ci:`, `build(deps):`).
- Shared utils are **duplicated** per service (`xerafinUtil/xerafinUtil.py` under each of cardbox/login/quiz/sloth/stats, `cardbox/cardbox/xerafinLib.py`, and a top-level `xerafinLib/`). Mirror changes across all copies.
- `.env` contains real-looking credentials — never commit or echo it.
