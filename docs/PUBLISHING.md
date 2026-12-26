# Publish campus data

## One-step publishing

**Publish public data** in admin updates the live site without a computer. The Worker calls a Cloudflare deploy hook, and the build ([refresh_snapshot.mjs](../frontend/scripts/refresh_snapshot.mjs)) collects the approved data, checks it, gives it the next sequence number and deploys. The first one took about two and a half minutes. Admin shows when it is live, and warns if it has not arrived after ten minutes. If any check fails, the build stops and the current site stays up. Look under **Workers & Pages > campus-nav > Deployments** for the reason.

Set it up once:

1. Cloudflare dashboard: **Workers & Pages > campus-nav > Settings > Builds > Deploy Hooks**. Create one named `Publish button` for the branch `main` and copy its address.
2. In the same Worker: **Settings > Variables and Secrets > Add**. Type **Secret**, name `PUBLISH_HOOK_URL`, value the copied address. Save and deploy.
3. In admin, click **Publish public data**. It should say "Updating the site…", then "Live" a few minutes later.

Treat the address like a password: anyone who has it can start builds. To switch the feature off, delete the secret; the button then only prepares the export described below.

- Every Cloudflare build collects approved data, so a code push also sends approved changes to visitors. Unapproved events never leave the Worker.
- These releases are not committed. The copy in Git is only a starting point, and the live sequence number is normally higher.
- If every event and menu disappears, the build stops as a precaution. To empty the schedule on purpose, turn it off in **Settings**.
- Poster and menu images are still files in the repository.
- Worker settings belong in `cloudflare.config.ts`. Deploys use `--force`, so the next one replaces settings changed in the dashboard. Secrets are kept.

## Publish by hand

Use one publisher at a time. Start from the latest deployed main and wait for
each deployment to finish before exporting the next revision. Never reuse a
sequence for different contents. If visitors see **Version conflict**, the app
keeps the saved copy and backs off. Publish the intended data with a sequence
higher than both conflicting versions, then verify the deployed pointer.

Staff edit events and road closures in the separate campus admin console. The Worker stores the edits in D1. **Publish public data** advances the public revision and clears the Worker snapshot cache at that Cloudflare location. Other locations can serve that cached view for up to 60 seconds. The button prepares the public export. A static deploy updates what visitors see.

## Add a food court menu photo

1. Export the approved photo as WebP. Use a long side of at most 1,600 pixels and aim for 200 KB or less.
2. Save it as `frontend/public/menus/<venue-id>-<YYYY-MM-DD>.webp`. Use the actual date the photo was taken. The venue IDs are `food-aswins`, `main-canteen`, `food-metro`, `food-pr`, `food-rishabhs` and `food-snowcube`.
3. Add or update the venue's entry in [foodMenus.json](../frontend/src/data/foodMenus.json). Set `file` to the matching `/menus/...` URL, `date` to the date in the filename, and `alt` to a short description. Keep one entry per venue. Use a new dated URL when retaking a photo so returning visitors pick up the new image.
4. Run `npm.cmd run build:cloudflare` and `node scripts/verify_static_menus.mjs` from `frontend` with the Playwright setup in [AGENTS.md](../AGENTS.md). Deploy the image and manifest together. No admin publish is needed.

Photos are fetched on first view and cached for subsequent offline visits. New visitors see the venue and its directions even if no image exists. Legacy snapshot fields, menu endpoints and D1 tables remain available for older clients. Before retiring them, confirm the rollout is complete and get owner approval.

## Add an event poster or photos

1. Find the event ID. In admin, open **More** on the event to see its poster file name, for example `/posters/robo-race-1a2b3c4d-1.webp`. For an approved event, **Open event page** opens `/event/<event-id>`.
2. Export each image as WebP, long side at most 1,600 pixels, about 200 KB or less. Save it as `frontend/public/posters/<event-id>-<n>.webp`, with `n` from 1 to 99.
3. Add the event to `events` in [eventPosters.json](../frontend/src/data/eventPosters.json), up to 11 images. The first is the banner; all appear under **Posters and photos**:

   ```json
   "robo-race-1a2b3c4d": [{ "file": "/posters/robo-race-1a2b3c4d-1.webp", "alt": "Robo Race poster" }]
   ```

4. From `frontend`, run `npm.cmd run build:cloudflare` and `npm.cmd run test:static-posters` with the Playwright setup in [AGENTS.md](../AGENTS.md). Deploy the images and manifest together.

Images load when the event page opens and stay available offline afterwards. Visitor pages ignore poster and photo addresses stored in D1 or the snapshot, and event pages show no QR code. Print QR codes with **QR ↓** in admin. Upload endpoints and D1 tables remain for now.

Only add images cleared for public release. Anything under `frontend/public/posters/` can be downloaded directly, even before its event appears in the schedule.

To find published events that still carry older Worker media URLs, run this from `frontend`:

```powershell
$pointer = Get-Content public/data/version.json -Raw | ConvertFrom-Json
$snapshot = Get-Content (Join-Path public/data $pointer.file) -Raw | ConvertFrom-Json
$snapshot.schedule.data | Where-Object {
  (@($_.poster_url) + @($_.photo_urls)) -match '^(?:https?://[^/]+)?/media/'
} | Select-Object id, name
```

## Turn the schedule off or on

For a deployment that does not need events, a Super Admin opens **Settings** in the admin console and clicks **Turn schedule off** (or **on**). Event records stay in D1. Visitors see the change only after **Publish public data** followed by the export and deploy below, so the switch adds no visitor Worker requests.

While off, the export holds no events, event pages and old event links open the home map, the Schedule button is hidden, Ask Campus offers no event answers, and public event QR codes and media return 404. The deployed Worker must already include this switch before an export can carry it.

## Publish a release

1. Save changes in the admin console and approve each event that should be public. Event contact details are excluded from the export.
2. From `frontend`, record the current UTC time before clicking **Publish public data**. Keep it for the export's freshness check.

   ```powershell
   $publishedAfter = (Get-Date).ToUniversalTime().ToString('o')
   ```

3. Click **Publish public data** and wait for the confirmation. Export and review the four public views. The default URL is the campus Worker public snapshot endpoint. Use `--url` with the public snapshot endpoint for an authorized alternate environment.

   ```powershell
   npm.cmd run publish:snapshot -- --since $publishedAfter --dry-run
   npm.cmd run publish:snapshot -- --since $publishedAfter
   git status --short -- public/data
   git diff --stat -- public/data
   Get-Content public/data/version.json
   ```

   The dry run and the export each make one public request. If the source is stale, wait for the edge copy's 60-second lifetime to expire and retry with the same timestamp. If it remains stale, confirm the console reported success and the export points at the same environment. An unchanged public snapshot is refused by default. Use `--force` only for an intentional reissue.

4. Run the release guard before building. The checked-in bootstrap is intentionally blocked. A truly empty public release requires an explicit `--allow-empty` export, which records the approval in the pointer.

   ```powershell
   node scripts/verify_release_snapshot.mjs
   npm.cmd run build:cloudflare
   ```

5. Verify the exporter reported the intended event and closure changes. Review the pointer, the new payload, and the old payload removal if one is listed. The pointer's sequence must advance by one. Run the repository gates, commit the pointer and payload together, then use the existing [Cloudflare deployment flow](../README.md).
6. Before the first static release goes live, replace the local bootstrap snapshot with an export from the real D1 environment. Verify the deployment succeeded, then check the pointer and its named file on the visitor origin. Open the schedule and confirm a known approved event. Verify a known closure and a route around it. Confirm a previously opened foreground tab receives the new data.

## Fest rollout

Deploy the static release **at least three days before the fest** so returning devices have time to update. Legacy clients keep reading the Worker endpoint at `/snapshots/campus.json` on their old five-minute foreground schedule. Estimate that transition traffic using **visitors × legacy share × sessions per visitor × old calls per session**. At 20,000 visitors, a 25% legacy share and three 10-minute sessions per person add 30,000 Worker calls per day. See [capacity scenarios](CAPACITY.md#legacy-clients-at-20000-visitors).

For the first real publication, run this from `frontend` after approving the intended events. Record the timestamp before clicking **Publish public data** in admin. Wait for the success message before running the remaining commands.

```powershell
$publishedAfter = (Get-Date).ToUniversalTime().ToString('o')
# Click "Publish public data" in admin and wait for success.
npm.cmd run publish:snapshot -- --since $publishedAfter
node scripts/verify_release_snapshot.mjs
$pointer = Get-Content public/data/version.json -Raw | ConvertFrom-Json
$snapshot = Get-Content (Join-Path public/data $pointer.file) -Raw | ConvertFrom-Json
[pscustomobject]@{
    ApprovedEvents = @($snapshot.schedule.data).Count
    GeneratedAt = $pointer.generatedAt
}
npm.cmd run build:cloudflare
```

Confirm the event count matches the approved public schedule and `GeneratedAt` is later than the pre-click timestamp. Review the generated files and follow the release steps above. After deploying, verify that the visitor origin serves that same sequence and generation time.

An open legacy app keeps its current worker while the replacement waits. After the waiting worker installs, close all old Campus Navigator windows and reopen the app online. The legacy build cannot show the new notice. If the update is discovered during that reopen, another full close and reopen may be needed. There is no time bound while an old or offline window remains open.

The exporter is credential-free. Staff keep admin access keys and Cloudflare credentials in their password manager or signed-in tools. Keep both out of Git and out of terminal transcripts.

## Closure latency and rollback

For a healthy foreground visitor, closure propagation is **deploy time + up to one poll interval**, plus the time to download and apply the update. The nominal interval is 120 seconds with ±20% jitter, so the scheduled wait can be up to 144 seconds. Deploy and download times are **UNMEASURED**. Offline, hidden or backing-off sessions may take longer.

To roll back code, revert the relevant commit and redeploy, or choose a previous deployment in the Cloudflare dashboard's **Deployments** tab. Existing D1 edits remain in place. The prior deployment's assets can serve fresh profiles. Returning profiles keep the highest accepted snapshot sequence, so an older pointer alone cannot roll back their data. [Cloudflare rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

Do not use the Deployments tab to undo a bad publish: phones that already took it ignore the older version and stay on the bad data until a higher sequence arrives. Visitor data is rolled back only by re-exporting as below.

To roll back visitor data, select the previously good public JSON file from the retained assets or Git. From the latest publication's HEAD, export that file again with `--force`. This issues a higher sequence while reusing the known-good content. Commit the resulting pointer and payload and deploy them together. Apply any desired D1 corrections separately before the next live export.

```powershell
$knownGood = 'public/data/snapshot.<known-good-hash>.json'
npm.cmd run publish:snapshot -- --from-file $knownGood --force
```
