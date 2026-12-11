# Third-party notices

This project includes third-party open source software dependencies.
This file is a human-readable starting point for attributions; for an authoritative inventory, generate and review SBOMs for the exact release artifacts.

## Core runtime (Docker) - direct dependencies

Each list item starts with the package names as they appear in the dependency
files, separated by commas. `scripts/check_docs.py` checks these lists against
the dependency files and the `Dockerfile`.

Python backend (shipped set: `backend/requirements-runtime.txt`):
- FastAPI (MIT)
- Starlette (BSD-3-Clause)
- Uvicorn (BSD-3-Clause)
- SQLAlchemy (MIT)
- Alembic (MIT)
- Pydantic, pydantic-settings (MIT)
- Authlib (BSD-3-Clause)
- joserfc (BSD-3-Clause)
- bcrypt (Apache-2.0)
- cryptography (Apache-2.0 OR BSD-3-Clause)
- aiosqlite (MIT)
- psycopg (LGPL-3.0-only; PostgreSQL driver, installed with its binary extra (psycopg-binary) and used unmodified as a separately installed library that can be replaced with another build. Source: https://github.com/psycopg/psycopg. The license text is in `third-party-licenses/LGPL-3.0.txt`, together with the GNU GPL version 3 it refers to in `third-party-licenses/GPL-3.0.txt`. The binary package bundles libpq and its dependencies under their own licenses.)
- python-multipart (Apache-2.0)
- aiosmtplib (MIT)
- email-validator (Unlicense)
- httpx (BSD-3-Clause)

Python testing and development tools (`backend/requirements.txt`; not shipped):
- pytest (MIT)
- pytest-asyncio (Apache-2.0)
- respx (BSD-3-Clause)
- ruff (MIT)

Frontend (see `frontend/package.json` and `frontend/package-lock.json`):
- React, react-dom (MIT)
- @hookform/resolvers (MIT)
- @tanstack/react-query (MIT)
- @tanstack/react-virtual (MIT)
- Recharts (MIT)
- jsPDF (MIT)
- react-hook-form (MIT)
- zod (MIT)
- Vite, @vitejs/plugin-react (MIT; build only)
- Vitest (MIT; testing only)
- @vitest/coverage-v8 (MIT; testing and coverage only)
- @playwright/test (Apache-2.0; browser testing only)
- @testing-library/jest-dom, @testing-library/react, @testing-library/user-event (MIT; testing only)
- @types/react, @types/react-dom (MIT; development only)
- ESLint, @eslint/js, eslint-plugin-react-hooks (MIT; development only)
- jsdom (MIT; testing only)

## Fonts and other assets

The frontend bundles the Space Grotesk, Outfit, and DM Mono webfonts under `frontend/public/fonts/` (no external font CDN).
These fonts are distributed under the SIL Open Font License 1.1; see `frontend/public/fonts/OFL-1.1.txt`.

## Container base images

The Docker build currently uses:
- `node:22-alpine` (build stage)
- `python:3.12-slim` (runtime stage)

These images contain additional third-party components and OS packages; include a container SBOM in release artifacts when distributing images.
