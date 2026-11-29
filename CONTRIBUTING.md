# Contributing

- Put visitor and admin UI in `frontend/src/`. Put API routes, role checks, and D1 changes in `frontend/worker/`.
- Follow the surrounding file style. React components use PascalCase, hooks use the `use…` prefix, and routing and data modules use descriptive camelCase names.
- From `frontend/`, run `npm run lint`, `npm run test:cloudflare`, `node scripts/verify_pwa.mjs`, and `npm run build:cloudflare`. Use the local fixtures for admin and data tests.
- For routing changes, run `npm run test:parity -- --quick` from `frontend/` with `python3` available, and `python backend/scripts/route_quality_test.py` from the repo root. After editing graph or location source data, run `python backend/scripts/bake_static_data.py` and repeat it with `--check`.
- Preserve graph IDs, route response shapes, and IndexedDB keys. Keep admin-only assets out of visitor precaching.
- Keep commits focused, with a descriptive subject. Use `docs:` for documentation and `chore(repo):` for repository housekeeping.
