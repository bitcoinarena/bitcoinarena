// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NEW RELEASE IS AVAILABLE: the newest release as the Arena site names it (release/latest.json, written by
// tools/release/latest.mjs and signed with the release key), read when the owner page asks (/owner/version) and kept for six hours.
// Offered only when the signature verifies with the release key and its version is newer than this node's; anything else says why.
import { createHash } from 'node:crypto';
import { parseSums } from '../../arena-installer/src/release-verify.js';
const LATEST_URL = 'https://testnet.bitcoinarena.io/release/latest.json';
const TTL_MS = 6 * 3600_000;
// THE UPDATER SERVICE KEEPS A READ ONE MINUTE (kanban #765, measured 2026-10-29: 2026.1.9.12 live on the channel from ~12:14Z, and the
// inst577 nodes' checks at 12:30, 12:34 and 12:35Z all said "up to date (2026.1.9.11)" - `bitcoinarena auto-update` holds one reader for its
// whole life, and at the six hours above its "every 30 min" read the channel once in 6 h): below its 30-minute checks, so each check reads
export const SERVICE_TTL_MS = 60_000;

/**
 * WHERE THE NEWEST RELEASE IS READ (kanban #546, 2026-10-20: "a signed, unlisted latest.json, read only when ARENA_LATEST_URL is set,
 * and only when that URL is limited to testnet.bitcoinarena.io"): the production latest.json unless ARENA_LATEST_URL (or the node's
 * arena.conf `latest_url`, which an update keeps where a launcher's env would be rewritten) names an https latest.json on the Arena
 * testnet site - a test channel, still believed only under the release key's signature. Anything else is refused and the production
 * URL read. ARENA_RELEASE_LATEST_URL='' (empty) still turns the checks off. Answers { url, why }.
 */
export const TEST_CHANNEL_RE = /^https:\/\/testnet\.bitcoin-?arena\.io\/[A-Za-z0-9._\/-]*latest\.json$/;
export function latestUrlFrom(env = process.env, conf = {}) {
  if (env.ARENA_RELEASE_LATEST_URL === '') return { url: '', why: 'release checks are off (ARENA_RELEASE_LATEST_URL is empty)' };
  const given = env.ARENA_LATEST_URL || conf.latest_url || '';
  if (!given) return { url: LATEST_URL, why: null };
  if (TEST_CHANNEL_RE.test(given)) return { url: given, why: `the test channel ${given}` };
  return { url: LATEST_URL, why: `${given} is not a latest.json on https://testnet.bitcoinarena.io/: refused, the production release read` };
}

/** Is version `a` newer than `b`? Releases are 2026.xx.yy and a fix 2026.xx.yy.zz (2026-10-19), compared part by part (a missing
 *  fourth part is 0: 2026.1.1.1 is newer than 2026.1.1); then a release over its own pre-releases, then rc.N by N (the older x.y.z-rc.N). */
export function newerVersion(a, b) {
  const parse = (v) => { const m = /^v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.]+))?$/.exec(String(v || '').trim()); return m ? { n: [+m[1], +m[2], +m[3], +(m[4] || 0)], pre: m[5] || null } : null; };
  const x = parse(a), y = parse(b);
  if (!x) return false;
  if (!y) return true;
  for (let i = 0; i < 4; i++) if (x.n[i] !== y.n[i]) return x.n[i] > y.n[i];
  if (!x.pre || !y.pre) return !x.pre && !!y.pre;
  const px = x.pre.split('.'), py = y.pre.split('.');
  for (let i = 0; i < Math.max(px.length, py.length); i++) {
    if (px[i] === undefined) return false;
    if (py[i] === undefined) return true;
    const nx = /^\d+$/.test(px[i]), ny = /^\d+$/.test(py[i]);
    if (px[i] !== py[i]) return nx && ny ? Number(px[i]) > Number(py[i]) : nx !== ny ? !nx : px[i] > py[i];
  }
  return false;
}

/**
 * The reader: read(ownVersion) answers { checkedMs, latest: { version, tag, release, commit, assets, download } | null, newer, why }. `verify(bytes, sigB64)`
 * checks the release key's signature (the installer's release-verify.js; a node without it offers nothing).
 * THE RELEASE CHANNEL IS A LIST (kanban #3971, spec §25A.6: "the release's signed manifest from the site, from the source repository, and
 * from any node's GET /release/latest.json - a release is taken on its signature, never on where it came from"): `url` the first source,
 * `urls` more beside it (all read at once; the newest version among those that verify is taken, so one stale copy holds nothing back),
 * and `more()` the sources asked only when none of those verified - other nodes' GET /release/latest.json, at most MORE_MOST of them.
 */
export const MORE_MOST = 4;
// NODES ARE ASKED ON EVERY CHECK (RULED 2026-11-29 on kanban #3971, comment 12044): "Asking them only when the site fails means a site that answers
// with an OLD release is believed, and withholding is exactly what a list is meant to defeat. Every check asks the followed publisher's sources AND
// two census nodes chosen at random ..., and the newest release that verifies under that publisher's current key set wins (highest seq, never
// lower than the one held)." `more()` names the census nodes' copies; MORE_ASKED of them, drawn at random, are read beside the sources each check.
// A test channel passes no `more` and keeps asking its own source only, as built.
export const MORE_ASKED = 2;
const pickRandom = (xs, n, random) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };
// A SMALL FILE, READ BOUNDED (kanban #4844): latest.json, SHA256SUMS, their signatures and key-set changes stop at SMALL_BYTES, the reader cancelled
const SMALL_BYTES = 2 ** 20;
// A LATEST.JSON AND ITS SIGNATURE ARE SMALLER STILL (kanban #4631, audit wf20 d0-update-installer-1): one census seat answering
// GET /release/latest.json and .sig with endless bodies had ~3 MiB of each read per check; a latest.json stops at 256 KiB, its .sig at 64 KiB
const LATEST_BYTES = 256 * 1024, LATEST_SIG_BYTES = 64 * 1024;
const getSmall = async (fetcher, x, most = SMALL_BYTES) => {
  const r = await fetcher(x, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
  if (r.status !== 200) throw new Error(`${x} answered ${r.status}`);
  if (r.body && typeof r.body.getReader === 'function') {
    const rd = r.body.getReader(), parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      n += value.length;
      if (n > most) { try { await rd.cancel(); } catch { /* gone already */ } throw new Error(`${x} is larger than ${most} bytes`); }
      parts.push(Buffer.from(value));
    }
    return Buffer.concat(parts);
  }
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > most) throw new Error(`${x} is larger than ${most} bytes`);
  return b;
};

/**
 * AN OFFER BACKED BY THE THRESHOLD (kanban #4844, audit wf20 f0-collusion-installer-1): latest.json is believed under ONE key of the publisher's
 * set ("an offer only"), so one key holder below the 2-of-3 threshold plus one census node (or one of several sources) offered a made-up
 * version 2099.0.0, the newest-wins and never-lower rules held it for good, and every 30-min auto update ended "refused" - real releases,
 * security fixes too, never taken, network-wide through GET /release/latest.json. The confirmer reads the offer's own SHA256SUMS and
 * signatures (download.base, as auto-update.js does) and answers ok only when `release(sums, { sig, sigs, keysets })` - the same threshold
 * check the install makes - passes, every asset the offer names is the line SHA256SUMS names for it, and SHA256SUMS names an asset of the
 * offer's version (an older real SHA256SUMS does not back a new number). -> async (latest) => { ok, why }.
 */
export function thresholdConfirm({ release, fetcher = fetch } = {}) {
  return async (latest) => {
    try {
      const d = latest && latest.download;
      if (!d || typeof d.base !== 'string' || !/^https?:\/\//.test(d.base)) return { ok: false, why: `release ${latest && latest.version} names no download to check its SHA256SUMS at` };
      const at = (x) => { const u = new URL(String(x), d.base); if (!/^https?:$/.test(u.protocol)) throw new Error(`${u.href} is not http(s)`); return u.href; };
      const sums = await getSmall(fetcher, at(d.sums || 'SHA256SUMS'));
      const sig = await getSmall(fetcher, at(d.sig || 'SHA256SUMS.sig')).then((b) => b.toString('utf8'), () => '');
      const sigs = await getSmall(fetcher, at(d.sigs || 'SHA256SUMS.sigs')).then((b) => b.toString('utf8'), () => '');
      const keysets = [];
      for (const k of Array.isArray(d.keysets) ? d.keysets.slice(0, 8) : []) { try { keysets.push(JSON.parse((await getSmall(fetcher, at(k))).toString('utf8'))); } catch { /* the chain stops there */ } }
      const v = release(sums, { sig, sigs, keysets });
      if (!v || !v.ok) return { ok: false, why: `release ${latest.version}'s SHA256SUMS is not signed by the publisher's threshold: ${(v && v.why) || 'refused'}` };
      const lines = parseSums(sums);
      if (!lines || !lines.size) return { ok: false, why: `release ${latest.version}'s SHA256SUMS is empty, malformed or repeats a file name` };
      const named = Object.entries(latest.assets || {});
      if (!named.length || named.some(([n, h]) => lines.get(n) !== String(h).toLowerCase())) return { ok: false, why: `release ${latest.version} names assets its signed SHA256SUMS does not` };
      if (![...lines.keys()].some((n) => n.includes(`-${latest.version}-`))) return { ok: false, why: `the signed SHA256SUMS holds no asset of release ${latest.version}` };
      return { ok: true };
    } catch (e) { return { ok: false, why: `release ${latest && latest.version}'s SHA256SUMS could not be read: ${e.message}` }; }
  };
}

export function latestReleaseReader({ url = latestUrlFrom().url, urls = [], more = null, fetcher = fetch, verify, confirm = null, now = Date.now, ttlMs = TTL_MS, random = Math.random } = {}) {
  let kept = null, pending = null;
  let held = null;   // the newest verified answer taken so far: a later check never goes below it
  // kanban #4844: with `confirm` (thresholdConfirm), only an offer its threshold-signed SHA256SUMS backs is held, outranks another or is taken
  // from a census node; the offers found backed, by their bytes' SHA-256 (at most 64 kept)
  const backed = new Set();
  const backedBy = async (a) => {
    const id = createHash('sha256').update(a.signed.body).digest('hex');
    if (backed.has(id)) return { ok: true };
    const c = await confirm(a.latest);
    if (c && c.ok) { if (backed.size >= 64) backed.clear(); backed.add(id); }
    return c || { ok: false, why: 'not checked' };
  };
  const readOne = async (u) => {
    try {
      const [body, sig] = await Promise.all([getSmall(fetcher, u, LATEST_BYTES), getSmall(fetcher, `${u}.sig`, LATEST_SIG_BYTES)]);
      if (!verify(body, sig.toString('utf8'))) return { latest: null, why: 'the published newest release is not signed by the Arena release key' };
      const j = JSON.parse(body.toString('utf8'));
      // the assets' SHA-256 and where a node downloads them (auto update): both under the release key's signature
      return { latest: { version: String(j.version), tag: String(j.tag || ''), release: String(j.release || ''), commit: String(j.commit || ''),
        assets: j.assets && typeof j.assets === 'object' ? j.assets : {}, download: j.download && typeof j.download === 'object' ? j.download : null }, why: null,
        // THE SIGNED BYTES THEMSELVES (kanban #3969, spec §25A.6): GET /release/latest.json hands them on as read, with their signature, so
        // anyone checks them against the publisher's keys; never anything this node did not verify
        signed: { body, sig: sig.toString('utf8') }, from: u };
    } catch (e) { return { latest: null, why: `the newest release could not be read: ${e.message}` }; }
  };
  // the newest of the verified answers; none: the first source's why, with how many others failed
  const best = (got) => {
    const ok = got.filter((x) => x.latest);
    if (ok.length) return ok.reduce((a, b) => (newerVersion(b.latest.version, a.latest.version) ? b : a));
    return got.length > 1 ? { latest: null, why: `${got[0].why} (and ${got.length - 1} other source${got.length > 2 ? 's' : ''}: ${got.slice(1).map((x) => x.why).join('; ')})` } : got[0];
  };
  const fetchOnce = async () => {
    if (!url) return { latest: null, why: 'release checks are off on this node' };
    if (!verify) return { latest: null, why: 'this node has no release verifier (run from a release)' };
    const first = [...new Set([url, ...urls].filter((x) => /^https?:\/\//.test(String(x || ''))))];
    let extra = [];
    if (typeof more === 'function') {
      try { extra = pickRandom([...new Set((await more()) || [])].filter((x) => /^https?:\/\//.test(String(x || '')) && !first.includes(x)).slice(0, 64), MORE_ASKED, random); } catch { extra = []; }
    }
    // the sources and the drawn nodes at once; the newest that verifies wins - a source's failure is said only when nothing verified
    const answers = await Promise.all([...first, ...extra].map(readOne));
    if (typeof confirm === 'function') {
      // kanban #4844: the newest BACKED offer wins and alone is held; nothing backed: the sources' newest is shown (marked), never held, and
      // a census node's copy is never taken on one key
      await Promise.all(answers.map(async (a) => { if (a.latest) { const c = await backedBy(a); a.backed = !!c.ok; if (!c.ok) a.unbacked = c.why; } }));
      const ok = answers.filter((a) => a.latest && a.backed);
      let got = ok.length ? best(ok) : best(answers.slice(0, first.length));
      if (held && (!got.latest || !got.backed || newerVersion(held.latest.version, got.latest.version))) got = { ...held, ...(got.latest && !got.backed ? { stale: got.unbacked } : got.latest ? {} : { stale: got.why }) };
      if (got.latest && got.backed) held = got;
      return got;
    }
    const fromSources = best(answers.slice(0, first.length)), fromNodes = extra.length ? best(answers.slice(first.length)) : null;
    let got = fromNodes && fromNodes.latest && (!fromSources.latest || newerVersion(fromNodes.latest.version, fromSources.latest.version)) ? fromNodes : fromSources;
    // NEVER LOWER THAN THE ONE HELD: a source or node answering an older signed release later does not take this node back
    if (held && (!got.latest || newerVersion(held.latest.version, got.latest.version))) got = { ...held, ...(got.latest ? {} : { stale: got.why }) };
    if (got.latest) held = got;
    return got;
  };
  return {
    async read(ownVersion) {
      if (!kept || now() - kept.checkedMs > ttlMs) {
        pending ??= fetchOnce().then((r) => { kept = { ...r, checkedMs: now() }; pending = null; return kept; });
        await pending;
      }
      return { ...kept, newer: !!kept.latest && newerVersion(kept.latest.version, ownVersion) };
    },
  };
}
