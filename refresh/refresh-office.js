#!/usr/bin/env node
/*
 * refresh-office.js — updates the «مكتب الترسانة» desks from real agent activity.
 *
 * NO SECRET IS NEEDED. office.enc.json is encrypted with a constant that is published in app.js
 * (OFFICE_KEY = 'ahmed-alaa-tarsana-office-v1', key = SHA-256 of that string). It keeps the file
 * from being plaintext to a casual reader; it does not protect it from anyone who reads app.js.
 * That is the point: any agent can run this refresh with no handover.
 *
 * WHAT IT READS
 *   --tsv   "<agent_id>\t<ISO-8601 UTC timestamp>", one row per agent.
 *   --file  office.enc.json (default /downloads/amrsaiedai/office.enc.json)
 *
 * WHAT IT WRITES
 *   office.enc.json, only when a desk's last activity actually moved, plus a bumped cache
 *   version in sw.js. Prints "CHANGED <n> desks · cache <v>" or "UNCHANGED"; summary in
 *   /tmp/refresh-status.json. UNCHANGED writes nothing, so a quiet night makes no commit.
 */
const fs = require('fs');
const crypto = require('crypto');

const OFFICE_KEY = 'ahmed-alaa-tarsana-office-v1';
const KEY = crypto.createHash('sha256').update(OFFICE_KEY, 'utf8').digest();

function arg(n, d) { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : d; }
const TSV = arg('tsv', '/tmp/agent_activity.tsv');
const FILE = arg('file', '/downloads/amrsaiedai/office.enc.json');
const SW = arg('sw', '/downloads/amrsaiedai/sw.js');

function decrypt(blob) {
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(blob.iv, 'base64'));
  const ct = Buffer.from(blob.ct, 'base64');
  d.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString();
}
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([c.update(Buffer.from(text)), c.final(), c.getAuthTag()]);
  return JSON.stringify({ v: 1, alg: 'AES-256-GCM', kdf: 'SHA-256(OFFICE_KEY)',
    iv: iv.toString('base64'), ct: ct.toString('base64') });
}

const office = JSON.parse(decrypt(JSON.parse(fs.readFileSync(FILE, 'utf8'))));

const activity = {};
fs.readFileSync(TSV, 'utf8').split('\n').forEach(function (line) {
  const p = line.trim().split('\t');
  if (p.length >= 2 && /^agent-/.test(p[0])) activity[p[0]] = p[1].trim();
});

let moved = 0;
function upd(desk) {
  if (!desk || !desk.agentId) return;
  const ts = activity[desk.agentId];
  if (ts && ts !== desk.lastAt) { desk.lastAt = ts; moved++; }
}
upd(office.boss);
(office.agents || []).forEach(upd);

if (!moved) {
  fs.writeFileSync('/tmp/refresh-status.json', JSON.stringify({ status: 'unchanged', desks: (office.agents || []).length + 1 }));
  console.log('UNCHANGED');
  process.exit(0);
}

office.built_at = new Date().toISOString();
office.content_hash = crypto.createHash('sha256').update(JSON.stringify({ boss: office.boss, agents: office.agents })).digest('hex').slice(0, 16);

fs.writeFileSync(FILE, encrypt(JSON.stringify(office)));

let bumped = null;
try {
  const sw = fs.readFileSync(SW, 'utf8');
  const m = sw.match(/ahmedalaa-v(\d+)\.(\d+)\.(\d+)/);
  if (m) {
    bumped = 'ahmedalaa-v' + m[1] + '.' + m[2] + '.' + (parseInt(m[3], 10) + 1);
    fs.writeFileSync(SW, sw.replace(m[0], bumped));
  }
} catch (e) { /* sw.js missing is not fatal */ }

fs.writeFileSync('/tmp/refresh-status.json', JSON.stringify({ status: 'changed', desks_updated: moved, built_at: office.built_at, cache: bumped }));
console.log('CHANGED ' + moved + ' desks' + (bumped ? ' · cache ' + bumped : ''));
