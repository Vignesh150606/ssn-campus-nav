# Open issues and verification

## Campus field checks

- **Unverified:** Check whether there is a separate direct walkway from the plaza at `n_99` to the corridor at `n_136`. The graph already connects those nodes via `n_193 → n_194 → n_137`, and `n_136` connects to `n_8`. Survey any separate walkway before proposing an edge. The original field investigation was removed from the tree and remains in Git history (`git show 3d5148b:FIELD_TEST_INVESTIGATION_REPORT.md`).
- **Unverified:** Trace the survey and contraction step near the `n_177`–`n_178`–`n_8` area. Were nearby degree-two nodes without destination connectors retained deliberately, or did they remain after contraction? The historical count needs rechecking against the current graph. See sections 5.1 and 7 of `ARCHITECTURAL_REVIEW.md` at `pre-cleanup` (`6217939`).
- **Unverified:** Inspect the crossings of `n_0–n_107` with `n_190–n_108` and `n_2–n_3` with `n_41–n_42`. Confirm whether paths meet physically. The user-confirmed `n_74–n_42` connection is already in the graph.
- **Unverified:** Review current long-detour findings on foot. Straight-line distance alone cannot show whether a pedestrian connection exists. Refresh the generated graph diagrams after any confirmed edit.
- **Unverified:** Reproduce GPS drift or late snapping on a physical phone, including after locking and reopening the app. Capture position, reported accuracy, and a short screen recording. Field evidence should guide whether edge-based snapping or position filtering is needed. See the GPS drift finding in `git show 1f879f1:IMPLEMENTATION_PLAN.md` and sections 5.4 and 7 of `ARCHITECTURAL_REVIEW.md` at `pre-cleanup` (`6217939`).
- **Unverified:** `UNVERIFIED_CONNECTOR_CAP_M` (in `backend/utils/router.py` and `frontend/src/offline/offlineRouter.js`) is a hardcoded per-node cap added after a field-verified bad snap. An earlier independent verification found that the nearest-node fallback could bypass the cap and that about 50 flagged nodes could repeat the symptom. That finding predates later changes; re-check it against the current code before extending the table (`git show 3d5148b:FINAL_VERIFICATION_REPORT.md`).

### Walking checklist

`frontend/scripts/verify_route_paths.mjs` checks every route from the desk and keeps this list. For each one, look for a real walkway the map is missing. Take the edit through the survey files, then remove the entry from the test.

- Path ends within 12 m of another path, so a joining walkway may be missing: just south of ECE Block (`n_48`), about 85 m north-west of Boys Hostel Office (`n_68`), about 100 m south of Boys Hostel Gate (`n_73`), and about 75 m north-west of the Cricket Ground (`n_89`).
- Paths cross without joining: beside SSN Fountain (`n_0–n_107` with `n_190–n_108`), and north of the Open Air Theatre (`n_2–n_3` with `n_41–n_42`).
- Routes more than twice the straight-line distance: Mechanical Block to Sports Complex and Main Canteen; Main Canteen to Sports Complex; CDC, IT Block and Central Library between each other; CSE Block to Open Air Theatre; SSN Fountain to ECE Block and Central Library; Boys Hostel Office to Biomedical, Chemical and Medical Center.

## App

- **Unverified:** On a real phone, check that the route line scales at once when zooming during navigation, and that the map stays steady while the phone turns.
- **Unverified:** On a real phone, check GPS, compass, offline routing and first-view tile speed.
- Ask Campus still needs owner-verified FAQs, accessibility details and the Google Form address for "Report a problem".
- Fest schedule: add the real events, and sponsor logos as local files once each sponsor has approved their use.
- Later: accessibility pass, Tamil and English text, low-end Android performance.

## Cloudflare acceptance

- Drop the unused feedback table in a later migration once the owner confirms its data can be deleted. The chatbot phase will add a “Report a problem” entry that opens an external Google Form, with no in-app submission.

- **Unverified:** Verify the first Git-triggered release and the campus event QR flow on an actual phone. Check admin approval and publishing, cached reopening, closure refresh, and service worker updates during active navigation.
- **Unverified:** Measure event-day snapshot traffic and headroom on Cloudflare before large campus use.
- Keep `/snapshots/*` for the static exporter and legacy clients during the first static release. Before retiring the legacy path, give the exporter a supported public source and verify the old clients have migrated. The UTC-midnight revision collision reproduced at `6217939` can still affect legacy clients. The static visitor app orders changes by publication sequence.
- Confirm public visibility rules for unapproved event media, and cover approval and image readability with isolated Worker fixtures.
- Confirm route API response and error compatibility for any callers that still use the Worker endpoint. Review the separate analytics batch limits if optional analytics is enabled.

Historical field reports and phase notes cited by repository files remain available for investigation. Verify their observations against the current graph and Worker before applying old recommendations.
