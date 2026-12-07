# refresh-office — keep «مكتب الترسانة» honest

The board at https://ahmed-alaa-eg.github.io/board-0fed899fa89f/ is a static GitHub Pages site.
Its payload `data.enc.json` only changes when someone commits a new one, so the office screen is a
snapshot and says so: the amber banner on the screen shows `data.office.built_at`, the moment the
data was captured. The ثلاثة buckets (حديث / ساعات / قديم) are computed against that capture time,
never against the visitor's clock.

This folder holds the one script that refreshes the snapshot.

## What it reads

- `--tsv` — two tab-separated columns, `<agent_id>` and an ISO-8601 UTC timestamp, one row per agent.
  Produce it from the observation database (tools box):

  ```
  tools observations sql --query "SELECT agent_id, to_char(max(ts) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS last_iso FROM chat_events WHERE ts >= '<seven days ago, e.g. 2026-12-01T00:00:00+02:00>' GROUP BY agent_id ORDER BY 2 DESC" --json | jq -r '.rows[] | @tsv' > /tmp/agent_activity.tsv
  tools workspace put --path /tmp/agent_activity.tsv
  ```

- `--data` — the encrypted payload, default `/downloads/amrsaiedai/data.enc.json`.
- `--key`  — the passphrase file, default `/downloads/amrsaiedai/.key`. Never print it, never commit it.

Each desk in the payload carries the `agentId` of the real task agent behind it, so the script
matches activity by id, not by Arabic name. Desks without an id are left alone.

## What it writes

- `data.enc.json` — same format (AES-256-GCM, PBKDF2-SHA256 600k, gzip), with fresh `lastAt` per
  desk, a new `built_at`, and a `content_hash` fingerprint of the desk state.
- `sw.js` — bumps the cache version (`ahmedalaa-vX.Y.Z` → `+1` patch) so the service worker drops
  the old payload.
- Before encrypting, every string in the payload is scrubbed of email addresses and Egyptian mobile
  numbers. That is deliberate: the file is public even though its contents are encrypted.

**It only writes when something changed.** If no desk's `lastAt` moved, or the resulting fingerprint
matches the stored one, it prints `UNCHANGED`, writes nothing, and exits 0 — a quiet night makes no
commit. A summary is left in `/tmp/refresh-status.json`.

## How to run it, end to end

1. `node /downloads/amrsaiedai/refresh/refresh-office.js --tsv /tmp/agent_activity.tsv`
   (run in the workspace box; it needs node, which the tools box does not have)
2. If it printed `CHANGED`, deploy the changed files with the GitHub web UI:
   - open `https://github.com/ahmed-alaa-eg/board-0fed899fa89f/edit/main/data.enc.json`
   - `find` for the code editor textbox **whose text matches /file contents/** (the first hit is
     usually the search box and silently commits nothing), fill it with the local file, click
     "Commit changes…", then the dialog's "Commit changes".
   - repeat for `sw.js` if the version was bumped.
3. Verify, do not assume: `curl -s https://ahmed-alaa-eg.github.io/board-0fed899fa89f/sw.js | grep -o
   'ahmedalaa-v[0-9.]*'` shows the new version, and the page's amber banner shows the new time.

## Why not a GitHub Action

Actions can rebuild the site but cannot reach the agent records, which are the source of truth for
"who worked when". A cron there would faithfully re-commit the same snapshot. The refresh has to run
where the records are.
