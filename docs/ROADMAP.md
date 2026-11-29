# Open issues and verification

## Campus field checks

- **Unverified:** Walk the gap from the `n_99` area toward `n_136` and `n_8`, and the separate `n_177`–`n_178`–`n_8` area near CSE/IT. Historical field notes found gaps and detours in these areas. Confirm walkability and record geometry before proposing edges.
- **Unverified:** Inspect the crossings of `n_0–n_107` with `n_190–n_108` and `n_2–n_3` with `n_41–n_42`. Confirm whether paths meet physically. The user-confirmed `n_74–n_42` connection is already in the graph.
- **Unverified:** Review current long-detour findings on foot. Straight-line distance alone cannot show whether a pedestrian connection exists. Refresh the generated graph diagrams after any confirmed edit.
- **Unverified:** Reproduce GPS drift or late snapping on a physical phone, including after locking and reopening the app. Capture position, reported accuracy, and a short screen recording. The earlier architecture review proposed edge-based snapping and position filtering. Field evidence should guide whether either is needed.

## Cloudflare acceptance

- **Unverified:** Verify the first Git-triggered release and the campus event QR flow on an actual phone. Check admin approval and publishing, cached reopening, closure refresh, and service worker updates during active navigation.
- **Unverified:** Measure event-day snapshot traffic and headroom on Cloudflare before large campus use. Prior Render load tests measured the retired deployment.
- Review the snapshot version collision at UTC midnight reproduced in the Cloudflare baseline review. If the first write shares the day's floor version, a subscriber can retain older schedule or closure data.
- Confirm public visibility rules for unapproved event media, and cover approval and image readability with isolated Worker fixtures.
- Confirm route API response and error compatibility for any callers that still use the Worker endpoint. Review the separate analytics batch limits if optional analytics is enabled.

Historical field reports and phase notes cited by repository files remain available for investigation. Verify their observations against the current graph and Worker before applying old recommendations.
