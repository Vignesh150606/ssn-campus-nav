@AGENTS.md

## Claude Code specifics

- The shell is PowerShell on Windows. Use `npm.cmd`, not `npm`, and apply the Windows gate setup from AGENTS.md first.
- Read the repo map in AGENTS.md before searching. Do not open whole source files or directories to orient yourself.
- Run only the gates relevant to the change. Say which you skipped and why.
- Do not run the full `test:parity` unless asked or the change touches routing.
- Plan before touching the Worker (`frontend/worker/`) or the snapshot pipeline (`export_snapshot.mjs`, `verify_release_snapshot.mjs`, `public/data/`).
- Never open `.env`, `.dev.vars`, or `backend/.env`.
- Commit and push only when the owner asks. Be direct, avoid unnecessary questions, and flag discrepancies.
