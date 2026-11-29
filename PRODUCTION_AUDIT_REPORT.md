# SSN Campus Navigator routing audit

This records a graph audit and the field checks it identified. For current architecture and operational guidance, see [Architecture](docs/ARCHITECTURE.md) and [Open issues](docs/ROADMAP.md). The original report is available in Git at `pre-cleanup`.

## Part 1. Graph findings

The audit measured 193 nodes, 244 edges, and 32 location connectors in one connected component. That survey version had no duplicate nodes or coordinates, self-loops, or zero-length edges. These are historical counts. Use the [graph validator](backend/scripts/validate_walkway_graph.py) to measure the checked-out data.

Two surveyed edge pairs crossed geometrically without sharing a junction. Their physical connections still need field verification.

| Edges | Historical crossing location |
| --- | --- |
| `n_0–n_107` and `n_190–n_108` | 6.2 m from `n_108` |
| `n_2–n_3` and `n_41–n_42` | 10.4 m from `n_42` |

The audit also found `n_74` near the line between `n_2` and `n_3`. Field confirmation later established the walkway from `n_74` to `n_42`, which is already in the graph.

## GPS and route checks

The audit verified accuracy-aware snapping and found that 200 sampled location and live-point routes passed connectivity, distance, gap, and determinism checks for that survey version. The current checks are listed in [AGENTS.md](AGENTS.md#checks). For later GPS accuracy findings, see the [field investigation](FIELD_TEST_INVESTIGATION_REPORT.md).

## Offline cache history

An earlier unused IndexedDB wrapper was removed after its API caller had been removed. The app now uses IndexedDB for its navigation bundle and optional analytics queue. See [Local navigation](docs/LOCAL_NAVIGATION.md) for the current data flow.
