# Contributing

This project is not open source ([LICENSE](LICENSE)). Only work agreed with the owner is accepted.

- Put visitor and admin UI in `frontend/src/`. Put API routes, role checks, and D1 changes in `frontend/worker/`.
- Follow the surrounding file style. React components use PascalCase, hooks use the `use…` prefix, and routing and data modules use descriptive camelCase names.
- Run the [checks in AGENTS.md](AGENTS.md#checks) before each commit that touches code. On Windows, use the [verified PowerShell setup](AGENTS.md#windows-powershell-gate-setup) first. Use the local fixtures for admin and data tests.
- After editing graph or location source data, run `python3 backend/scripts/bake_static_data.py` and repeat it with `--check`.
- Preserve graph IDs, route response shapes, and IndexedDB keys. Keep admin-only assets out of visitor precaching.
- Keep commits focused, with a descriptive subject. Use `docs:` for documentation and `chore(repo):` for repository housekeeping.
