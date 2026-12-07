#!/usr/bin/env node
/*
 * add-page.js — add one card to «صفحاتي وقنواتي» without touching the private payload.
 *
 * NO SECRET IS NEEDED. pages.enc.json uses a published constant from app.js
 * (PAGES_KEY = 'ahmed-alaa-pages-v1', key = SHA-256 of that string) — obfuscation, not secrecy,
 * exactly like office.enc.json. See README.md.
 *
 * USAGE
 *   node refresh/add-page.js --name "القرآن الكريم" --platform "فيسبوك — الصفحة" \
 *        --url "https://www.facebook.com/profile.php?id=..." [--handle "@name"]
 *
 * Prints ADDED / UNCHANGED. Writes pages.enc.json and bumps sw.js only when the card is new.
 * Then commit pages.enc.json (and sw.js) with the GitHub web UI, as README.md describes.
 *
 * RULES
 *   - Only a URL that was actually verified goes in. If you cannot confirm the page exists, do not
 *     add it; say which one is missing instead.
 *   - The url must start with https:// and the script refuses anything else.
 */
const fs = require('fs');
const crypto = require('crypto');

const PAGES_KEY = 'ahmed-alaa-pages-v1';
const KEY = crypto.createHash('sha256').update(PAGES_KEY, 'utf8').digest();

function arg(n, d) { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : d; }
const NAME = arg('name');
const PLATFORM = arg('platform', '');
const URL_ = arg('url');
const HANDLE = arg('handle', '');
const FILE = arg('file', '/downloads/amrsaiedai/pages.enc.json');
const SW = arg('sw', '/downloads/amrsaiedai/sw.js');

if (!NAME || !URL_) { console.error('need --name and --url'); process.exit(2); }
if (!/^https:\/\//.test(URL_)) { console.error('refusing a url that is not https://'); process.exit(2); }

function decrypt(blob) {
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(blob.iv, 'base64'));
  const ct = Buffer.from(blob.ct, 'base64');
  d.setAuthTag(ct.subarray(ct.length - 16));
  return JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString());
}
function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj))), c.final(), c.getAuthTag()]);
  return JSON.stringify({ v: 1, alg: 'AES-256-GCM', kdf: 'SHA-256(PAGES_KEY)',
    iv: iv.toString('base64'), ct: ct.toString('base64') });
}

const pages = decrypt(JSON.parse(fs.readFileSync(FILE, 'utf8')));
if (pages.some(function (p) { return p.url === URL_; })) {
  console.log('UNCHANGED (that url is already a card)');
  process.exit(0);
}

// Never leave a card without a label: the renderer shows platform and handle, and a missing one
// used to print "undefined" on the screen.
function labelFromUrl(u) {
  try {
    var x = new URL(u), h = x.hostname.replace(/^www\./, '');
    if (/youtube\.com$/.test(h) && x.pathname.indexOf('/@') === 0) return x.pathname.slice(1);
    if (/instagram\.com$/.test(h)) return x.pathname.replace(/\//g, '') || h;
    if (/facebook\.com$/.test(h)) return 'facebook';
    return h;
  } catch (e) { return 'رابط'; }
}
const card = { name: NAME, platform: PLATFORM || labelFromUrl(URL_), url: URL_ };
card.handle = HANDLE || labelFromUrl(URL_);
pages.push(card);
fs.writeFileSync(FILE, encrypt(pages));

let bumped = null;
try {
  const sw = fs.readFileSync(SW, 'utf8');
  const m = sw.match(/ahmedalaa-v(\d+)\.(\d+)\.(\d+)/);
  if (m) {
    bumped = 'ahmedalaa-v' + m[1] + '.' + m[2] + '.' + (parseInt(m[3], 10) + 1);
    fs.writeFileSync(SW, sw.replace(m[0], bumped));
  }
} catch (e) {}

console.log('ADDED ' + NAME + ' · ' + pages.length + ' cards' + (bumped ? ' · cache ' + bumped : ''));
