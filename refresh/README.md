# refresh-office — keep «مكتب الترسانة» honest

The board at https://ahmed-alaa-eg.github.io/board-0fed899fa89f/ is a static GitHub Pages site.
Its data only changes when someone commits a new file, so the office screen is a snapshot and says
so: the amber banner shows `built_at`, the moment the data was captured, and the three buckets
(حديث / ساعات / قديم) are computed against that capture time, never against the visitor's clock.

This folder holds the one script that refreshes the snapshot. **It needs no passphrase and no
handover from another agent.**

## Where the key is, and what it actually protects

Two different things are encrypted on this site, with two different keys.

1. `data.enc.json` — the private dashboard payload (tasks, projects, followups). Its key is derived
   with PBKDF2-SHA256 (600k iterations) from the passphrase Ahmed types into the gate. That key is
   **not in any published file**: `app.js` derives it from the typed passphrase and keeps it only in
   `sessionStorage` for that browser session (see `deriveKey` and `unlock`). Nobody can decrypt that
   file without the passphrase, so no agent needs to touch it, and none should.

2. `office.enc.json` — only the office desks (department names, job lines, timestamps, statuses, and
   the arsenal strip). It is encrypted with a **published constant**, so any agent can refresh it:

   - constant: `OFFICE_KEY = 'ahmed-alaa-tarsana-office-v1'`, defined in `app.js` (search `OFFICE_KEY`)
   - key: `SHA-256(UTF-8 bytes of that string)` -> 32 bytes
   - cipher: AES-256-GCM, 12-byte IV; `iv` and `ct` are base64, the GCM tag is appended to `ct`
   - file shape: `{v:1, alg:'AES-256-GCM', kdf:'SHA-256(OFFICE_KEY)', iv, ct}`

   Be clear about what this is: **obfuscation, not secrecy.** Anyone who reads `app.js` can decrypt
   `office.enc.json`. It keeps the file from being plaintext to a casual visitor; it does not protect
   it. That is deliberate, because it is what makes a handover-free refresh possible. The file holds
   no personal data: no phone number, no email address, no links.

   At load the page fetches `office.enc.json` and, if it decrypts, uses it in place of the office copy
   inside `data.enc.json`. If the fetch fails, the page falls back to that embedded copy, so a broken
   refresh can never blank the screen.

## What the script reads

- `--tsv` — two tab-separated columns, `<agent_id>` and an ISO-8601 UTC timestamp, one row per agent:

  ```
  tools observations sql --query "SELECT agent_id, to_char(max(ts) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS last_iso FROM chat_events WHERE ts >= '<seven days ago, e.g. 2026-12-01T00:00:00+02:00>' GROUP BY agent_id ORDER BY 2 DESC" --json | jq -r '.rows[] | @tsv' > /tmp/agent_activity.tsv
  tools workspace put --path /tmp/agent_activity.tsv
  ```

- `--file` — `office.enc.json` (default `/downloads/amrsaiedai/office.enc.json`). If the local copy is
  missing, fetch it from the repo first:
  `curl -s https://raw.githubusercontent.com/ahmed-alaa-eg/board-0fed899fa89f/main/office.enc.json -o /downloads/amrsaiedai/office.enc.json`

Each desk carries the `agentId` of the real task agent behind it, so activity is matched by id, not by
Arabic name. Desks without an id are left alone.

## What it writes

- `office.enc.json` — same format, fresh `lastAt` per desk, a new `built_at`, and a `content_hash`.
- `sw.js` — bumps the cache version (`ahmedalaa-vX.Y.Z` -> +1 patch) so the service worker drops the
  old file.

**Only when something changed.** If no desk moved it prints `UNCHANGED`, writes nothing, exits 0, so a
quiet night makes no commit. A summary lands in `/tmp/refresh-status.json`.

## How to run it, end to end

1. `node /downloads/amrsaiedai/refresh/refresh-office.js --tsv /tmp/agent_activity.tsv`
   (workspace box; it needs node, which the tools box does not have)
2. If it printed `CHANGED`, commit through the GitHub web UI:
   - `https://github.com/ahmed-alaa-eg/board-0fed899fa89f/edit/main/office.enc.json`
   - `.../edit/main/sw.js` if the cache version was bumped
   - Fill the code editor textbox **whose text matches /file contents/** — the first search hit is
     usually the search box, and filling that one commits nothing while the page still looks fine.
     Then click "Commit changes…", then the dialog's "Commit changes".
3. Verify, do not assume:
   `curl -s https://ahmed-alaa-eg.github.io/board-0fed899fa89f/sw.js | grep -o 'ahmedalaa-v[0-9.]*'`
   and open the page: the amber banner must show the new time.


## Adding a card to «صفحاتي وقنواتي»

Cards live in `pages.enc.json`, encrypted with the published constant `PAGES_KEY =
'ahmed-alaa-pages-v1'` in `app.js` (key = SHA-256 of that string, AES-256-GCM). Same deal as the
office feed: obfuscation, not secrecy, and no handover needed.

One command adds a card:

```
node /downloads/amrsaiedai/refresh/add-page.js \
  --name "القرآن الكريم" --platform "فيسبوك — الصفحة" \
  --url "https://www.facebook.com/profile.php?id=61582397411376"
```

It refuses anything that is not `https://`, refuses a URL that is already a card (prints
`UNCHANGED`), appends otherwise, rewrites `pages.enc.json`, bumps the cache version in `sw.js`, and
prints `ADDED … · N cards · cache ahmedalaa-vX.Y.Z`. Then commit `pages.enc.json` and `sw.js`.

Removing a card uses the same script, so nobody edits the file by hand:

```
node /downloads/amrsaiedai/refresh/add-page.js --remove --url "https://www.instagram.com/__form.x_/"
node /downloads/amrsaiedai/refresh/add-page.js --remove --name "FORMX"
```

It prints `REMOVED 1 card · N left · cache ahmedalaa-vX.Y.Z`, bumps the cache the same way, and says
`NOT FOUND` if nothing matched.

Rule that matters more than the mechanics: only a URL that was actually verified goes in. Facebook
blocks anonymous requests, so a page URL is verified by the agent that publishes there or by the
account holder, not by fetching it. If a page cannot be confirmed it stays off the screen and is
named in the report — the screen never carries a guessed link.

Current cards (9): سير وأثر ×3 (يوتيوب، فيسبوك، إنستجرام), ذِكْرْ (فيسبوك), القرآن الكريم (فيسبوك),
FORMX ×2 (فيسبوك، إنستجرام), Instinct AI (فيسبوك), لقطة ستور. Deliberately absent: «تذكرة» — no page
by that name exists in any session record.


### How a link gets verified before it becomes a card

Open it in a clean browser with no logins and read what lands. That works for YouTube, the store and
every Facebook page: a live page renders its name and follower count, and Facebook rewrites the
profile.php?id= URL to /people/<name>/<id>/ on its own.

Instagram cannot be verified this way and must not be faked either way: a real account, a dead handle
and an invented handle all return the identical login page. Do not read that login wall as evidence
that an account exists or that it does not. We also have no Graph API token, so Meta is reachable only
through the browser session, and that session belongs to the user — do not drive it through automation
just to check a URL. If an Instagram link cannot be confirmed by whoever runs the account, it stays
off the screen and is named in the report.

Cards removed for this reason: FORMX Instagram (@__form.x_, dead) and سير وأثر Instagram
(@seer_waathar, unverifiable). Both come back the moment a confirmed link exists.

## Why not a GitHub Action

Actions can rebuild the site but cannot reach the agent records, which are the source of truth for
"who worked when". A cron there would faithfully re-commit the same snapshot. The refresh has to run
where the records are.
