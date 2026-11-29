# Fest scaling integration provenance

The integration began at `pre-fest-merge`. Its four commits record what each lane supplied. Use [Architecture](ARCHITECTURE.md) for current behavior and [Cloudflare operations](CLOUDFLARE.md) for the current deployment.

| Lane | Archive | Commit | Scope |
| --- | --- | --- | --- |
| W2 | `files (14).zip` | `87ecd3b` | Snapshot envelope and publication interfaces |
| W1 | `files (13).zip` | `8c4a7e0` | Patch-listed client routing and graph checks. The bundled baseline checkout and Git metadata were excluded. |
| W3 | `files (15).zip` | `f2ea8e1` | Browser request measurement and build improvements from the supplied files |
| W4 | `files (16).zip` | `03c1b26` | Supplied API protection and health interfaces |

## Missing inputs

- The W1, W3, and W4 handoffs.
- W3 and W4 shared-file patches.
- W4 load-test scenarios and event-day checklist.
- The additional W2 test files cited by its handoff.

These inputs were unavailable for the original integration. Current test requirements are in [AGENTS.md](../AGENTS.md).
