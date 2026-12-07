#!/usr/bin/env node
/*
 * refresh-office.js — updates the «مكتب الترسانة» desks in data.enc.json from real agent activity.
 *
 * WHAT IT READS
 *   --tsv  a tab-separated file: "<agent_id>\t<ISO-8601 UTC timestamp>", one row per agent.
 *          Produce it with:
 *            tools observations sql --query "SELECT agent_id, to_char(max(ts) AT TIME ZONE 'UTC',
 *              'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM chat_events
 *              WHERE ts >= '<now - 7 days in +02:00>' GROUP BY agent_id" --json
 *          then convert the JSON rows to TSV.
 *   --data the encrypted payload, normally /downloads/amrsaiedai/data.enc.json
 *   --key  the passphrase file, normally /downloads/amrsaiedai/.key
 *
 * WHAT IT WRITES
 *   data.enc.json (only when the desk state actually changed) and, when it changed, a bumped
 *   cache version in sw.js so the service worker picks the new payload up.
 *
 * EXIT / OUTPUT
 *   prints "CHANGED <n desks>" or "UNCHANGED" on stdout; JSON summary in /tmp/refresh-status.json.
 *   Nothing is written when UNCHANGED, so a quiet night makes no commits.
 *
 * HOW TO RUN
 *   node refresh/refresh-office.js --tsv /tmp/agent_activity.tsv
 *   Then deploy data.enc.json (and sw.js if bumped) with the GitHub web-UI flow in README.md.
 */
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 ? process.argv[i + 1] : dflt;
}
const TSV = arg('tsv', '/tmp/agent_activity.tsv');
const DATA = arg('data', '/downloads/amrsaiedai/data.enc.json');
const KEY = arg('key', '/downloads/amrsaiedai/.key');
const SW = arg('sw', '/downloads/amrsaiedai/sw.js');

const pass = fs.readFileSync(KEY, 'utf8').trim();
const blob = JSON.parse(fs.readFileSync(DATA, 'utf8'));

function decrypt(b) {
  const k = crypto.pbkdf2Sync(pass, Buffer.from(b.salt, 'base64'), b.iter, 32, 'sha256');
  const ct = Buffer.from(b.ct, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(b.iv, 'base64'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return zlib.gunzipSync(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()])).toString();
}
function encrypt(json) {
  const gz = zlib.gzipSync(Buffer.from(json), { level: 9 });
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), iter = 600000;
  const k = crypto.pbkdf2Sync(pass, salt, iter, 32, 'sha256');
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(gz), c.final(), c.getAuthTag()]);
  return JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter, z: 'gzip',
    salt: salt.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64') });
}

const data = JSON.parse(decrypt(blob));
if (!data.office) { console.error('no data.office in payload'); process.exit(2); }

// ---- read activity ----
const activity = {};
fs.readFileSync(TSV, 'utf8').split('\n').forEach(function (line) {
  const p = line.trim().split('\t');
  if (p.length >= 2 && /^agent-/.test(p[0])) activity[p[0]] = p[1].trim();
});

// ---- update desks by agent id ----
let touched = 0;
function upd(desk) {
  if (!desk || !desk.agentId) return;
  const ts = activity[desk.agentId];
  if (ts && ts !== desk.lastAt) { desk.lastAt = ts; touched++; }
}
upd(data.office.boss);
(data.office.agents || []).forEach(upd);
if (!touched) { console.log('UNCHANGED'); fs.writeFileSync('/tmp/refresh-status.json', JSON.stringify({ status: 'unchanged', desks: (data.office.agents || []).length + 1 })); process.exit(0); }

// ---- rebuild capture time and fingerprint ----
data.office.built_at = new Date().toISOString();
const fp = crypto.createHash('sha256').update(JSON.stringify({
  boss: data.office.boss,
  agents: data.office.agents
})).digest('hex').slice(0, 16);
if (data.office.content_hash === fp) { console.log('UNCHANGED'); process.exit(0); }
data.office.content_hash = fp;

// ---- scrub personal identifiers from the whole payload before it is encrypted again ----
function scrub(v) {
  if (typeof v === 'string') {
    return v.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '')
            .replace(/\+?20?1[0125][0-9]{8}\b/g, '')
            .replace(/\s{2,}/g, ' ')
            .replace(/\s+(for|with|from|on|at|in)\s*$/i, '')
            .trim();
  }
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') { const o = {}; Object.keys(v).forEach(function (k) { o[k] = scrub(v[k]); }); return o; }
  return v;
}
const before = JSON.stringify(data);
const clean = scrub(data);
const scrubbed = JSON.stringify(clean);

fs.writeFileSync(DATA, encrypt(JSON.stringify(clean)));
let bumped = null;
try {
  const sw = fs.readFileSync(SW, 'utf8');
  const m = sw.match(/ahmedalaa-v(\d+)\.(\d+)\.(\d+)/);
  if (m) {
    const next = 'ahmedalaa-v' + m[1] + '.' + m[2] + '.' + (parseInt(m[3], 10) + 1);
    fs.writeFileSync(SW, sw.replace(m[0], next));
    bumped = next;
  }
} catch (e) { /* sw.js missing is not fatal */ }

const summary = { status: 'changed', desks_updated: touched, built_at: data.office.built_at,
  cache: bumped, scrubbed: scrubbed !== before };
fs.writeFileSync('/tmp/refresh-status.json', JSON.stringify(summary));
console.log('CHANGED ' + touched + ' desks' + (bumped ? ' · cache ' + bumped : ''));
