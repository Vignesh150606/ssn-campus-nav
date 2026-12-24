# Contributing

Error reports and fixes are welcome.

1. For a wrong place, route or label, [open an issue](https://github.com/Vignesh150606/ssn-campus-nav/issues) with the place name, what you saw and what you expected. Do not put personal details or access keys in it.
2. For a fix, fork the repository, create a branch, make one focused change, and open a pull request to `main` that says what was wrong and how you checked the fix.
3. The owner reviews and merges every pull request. A merge to `main` updates the live site.

Your contribution is accepted under the project's [MIT License](LICENSE).

## Working on the code

- Put visitor and admin UI in `frontend/src/`. Put API routes, role checks, and D1 changes in `frontend/worker/`.
- Follow the surrounding file style. React components use PascalCase, hooks use the `use…` prefix, and routing and data modules use descriptive camelCase names.
- Run the [checks in AGENTS.md](AGENTS.md#checks) before each commit that touches code. On Windows, use the [verified PowerShell setup](AGENTS.md#windows-powershell-gate-setup) first. Use the local fixtures for admin and data tests.
- After editing graph or location source data, run `python3 backend/scripts/bake_static_data.py` and repeat it with `--check`.
- Preserve graph IDs, route response shapes, and IndexedDB keys. Keep admin-only assets out of visitor precaching.
- Keep commits focused, with a descriptive subject. Use `docs:` for documentation and `chore(repo):` for repository housekeeping.
