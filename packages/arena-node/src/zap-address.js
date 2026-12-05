// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * A LIGHTNING ADDRESS THAT TAKES ZAPS (NIP-57).
 *
 * LUD-16's `name@host` is `https://host/.well-known/lnurlp/name`. This answers there (and at `/lnurlp/name`) with a LUD-06
 * pay request that says `allowsNostr` and names this server's own Nostr key, and at its callback mints an invoice of exactly
 * the amount asked: under SHA-256 of the zap request's JSON when the callback carries one (`nostr`, checked as NIP-57
 * appendix D says), else under the address's own metadata - a plain tip. It then watches each zap invoice and, once it is
 * paid, signs the zap receipt (kind 9735) with its key and hands it to `publish` for the relays the request named.
 *
 * The Lightning side is injected: `invoice({ name, amountMsat, descriptionHash })` -> { request, paymentHash } and
 * `lookup({ name, paymentHash })` -> { settled, preimage, settledAtS }. The receipt is signed by `curve` with `secret`.
 * Pending zaps are kept in `statePath` (JSON) when one is given, so a restart still issues their receipts.
 * CORS is open: the page that zaps is served from another origin.
 */
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { zapRequestStands, zapReceiptTemplate, ZAP_COMMENT_MAX } from '../../arena-protocol/src/zap.js';
import { relaySet } from '../../arena-protocol/src/nostr-relays.js';
import { lnurlFor } from '../../arena-protocol/src/bech32.js';
import { eventId } from './nostr-relay.js';
import { askerAddress } from './reach-check.js';
import { publicHttpsUrl } from './feedback-store.js';

const OPEN = { 'access-control-allow-origin': '*' };
const sha256hex = (s) => createHash('sha256').update(s).digest('hex');
const hex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const toHexB = (b) => Buffer.from(b).toString('hex');
// BOUNDS (kanban #1514): one signed zap request could be replayed at the callback without end, each call a new LND invoice, a new
// pending entry (one lookup every watchMs for an hour) and a whole rewrite of the state file. Open zaps are capped in total and per
// payer key, and the refusal log is a ring.
/** An expired zap whose lookup keeps failing leaves the book this long after its expiry (kanban #4242). */
const ZAP_LOOKUP_GRACE_S = 3600;
export const ZAP_PENDING_MAX = 1000;
export const ZAP_PENDING_PER_PAYER = 10;
export const ZAP_REFUSED_KEPT = 200;
// THE PAST RECEIPTS IN MEMORY ARE A RING TOO (kanban #4162, audit #4138 q90-longrun-nostr-1): every paid zap's receipt (its whole request as
// the description) was pushed onto `receipts` and never let go - ~9 KB a zap, ~400 MB a day at the mint caps, the server's heap to OOM.
// What still has to be published lives in `owed` and the state file; `receipts` keeps the newest ZAP_RECEIPTS_KEPT to look at.
export const ZAP_RECEIPTS_KEPT = 500;
// RECEIPTS DO NOT WAIT ON ANOTHER ZAP'S RELAYS (kanban #1828): the relays are the payer's own choice, and watch() used to await each
// publish before it looked at the next zap - one 1-sat zap naming 8 silent relays held every later receipt (and the expiry sweep)
// for 8 x 10 s. A paid zap's receipt is signed and kept at once; its publish runs beside the watcher, a few at a time, from a
// bounded queue (the oldest waiting one is dropped when it is full; the receipt itself stays in `receipts`, the newest ZAP_RECEIPTS_KEPT).
// ONE LANE PER RELAY HOST, AND NO RECEIPT DROPPED UNSENT (kanban #2249, #2261, #1489 a45-refute-17): that queue was one FIFO with 4
// shared slots, each held as long as the payer's relays took, so 4 one-sat zaps naming a silent relay held every later receipt for
// 10 s (K zaps: ceil(K/4) x 10 s), and 1000 more pushed a waiting honest receipt out of the queue, never to be sent. Now each
// (receipt, relay) is its own send, queued in the lane of the relay's host (hostname and effective port, #2398): at most
// ZAP_PUBLISH_PER_HOST sends to one host at once, ZAP_PUBLISH_PARALLEL in all, lanes taken in turn. A host whose last send took
// ZAP_PUBLISH_SLOW_MS or more (or failed) is not proven, and hosts not proven share all but ZAP_PUBLISH_RESERVED of the slots, so a
// payer's silent hosts cannot hold the sends to relays that answer. Receipts still owed a send are kept in the state file
// (`owed`) and published again after a restart; a send whose publish throws is tried again on a backoff, up to
// ZAP_PUBLISH_TRIES. When more than ZAP_PUBLISH_QUEUED sends wait, one is parked, not shed (kanban #2362, below).
export const ZAP_PUBLISH_PARALLEL = 32;
export const ZAP_PUBLISH_PER_HOST = 2;
export const ZAP_PUBLISH_RESERVED = 8;
export const ZAP_PUBLISH_SLOW_MS = 3000;
export const ZAP_PUBLISH_QUEUED = 1000;
export const ZAP_PUBLISH_PARKED = 8000;
export const ZAP_PUBLISH_TRIES = 6;
export const ZAP_PUBLISH_RETRY_MS = 30000;
const HOSTS_KEPT = 4096;
// HOLDING FOR GOOD (kanban #1683, #1743, #1801): the caps above had three ways round them.
// - The per-payer cap counted only invoiced zaps, so one key's requests sent at once all passed it while LND was minting: the
//   requests being minted now count against their payer too (`minting` maps request id -> payer key).
// - Keys cost nothing, so a full ZAP_PENDING_MAX refused every honest zap for the hour the strangers' invoices stayed open: a full
//   book now gives way - the oldest open zap is let go (looked up once more, so one paid at that moment still gets its receipt) and
//   the new one is taken. Nobody can hold the book shut; what stays bounded is the book itself.
// - The plain tip callback minted one invoice per call: a tip of the same name and amount gets the open, unpaid invoice again
//   (looked up first; ZAP_TIPS_KEPT of them kept, asks at the same moment share one mint).
// - And what any one asker can mint at all is bounded: ZAP_MINTS_PER_ASKER fresh invoices (zap or tip) per ZAP_ASKER_WINDOW_S, the
//   asker being the address the proxy in front saw (reach-check.js askerAddress, kanban #3055: the right-most X-Forwarded-For hop
//   our own proxy appended; cf-connecting-ip only with ARENA_TRUST_CF_CONNECTING_IP=1). A caller on this machine itself, with no proxy header, is this host's own tools and is not limited.
export const ZAP_TIPS_KEPT = 256;
export const ZAP_MINTS_PER_ASKER = 30;
export const ZAP_ASKER_WINDOW_S = 600;
export const ZAP_ASKERS_KEPT = 4096;
// FOR GOOD, AGAIN (kanban #1922, #1964, #1999; #1489 v1-refute-19-s2):
// - A zap let go from a full book could still be paid at LND, and was never looked up again: an honest zap paid after strangers filled
//   the book got no receipt. A let-go zap is now WATCHED UNTIL ITS INVOICE EXPIRES (`letGo`, saved with the book, looked up by watch()
//   like every open zap); nothing open is dropped before expiry. When the book and the let-go list are both full, a new zap is refused.
// - The asker is an IPv4 address or an IPv6 /64 (one /64 holds 2^64 addresses, each its own asker before), and on top of the
//   per-asker bound all callers that are not this host together mint at most ZAP_MINTS_ALL fresh invoices per window, so rotating
//   askers cannot exceed it: strangers alone keep at most ZAP_MINTS_ALL * (expiry / window + 1) zaps open, under the let-go room.
// - The asker table never drops a live window: when it is full of them, a new asker is refused.
// - A plain tip invoice is handed again only to the asker that got it (asker|name|amount): two tippers of the same amount are never
//   handed one bolt11 that only the first could pay.
export const ZAP_LET_GO_MAX = 4000;
export const ZAP_MINTS_ALL = 300;
// kanban #3379 (audit nostr a6-3-4): keyless plain tips take at most this many of the window's ZAP_MINTS_ALL - ten addresses' unpaid tips
// filled the whole cap first come, first served and every signed zap was refused for the window; the rest stays for signed zap requests
export const ZAP_TIPS_ALL = 150;
// kanban #3838 (audit r40 nostr-2, a bypass of #3379): a signed zap request costs nothing either (a fresh key, one local signature), so
// ten addresses sending 30 each under fresh keys still filled all ZAP_MINTS_ALL of the window and every honest zap was refused. The last
// ZAP_MINTS_FRESH of the window are kept for askers that have minted nothing in it yet: an asker that already minted is refused once
// ZAP_MINTS_ALL - ZAP_MINTS_FRESH are taken, so filling the cap takes that many distinct askers, not ten. ZAP_MINTS_ALL itself is unchanged.
export const ZAP_MINTS_FRESH = 60;
// AT ONCE, TOO (kanban #2302, #1489 a44-refute-56-s1): the window bounds above count mints, not mints in flight, so strangers from fresh
// addresses had up to ZAP_MINTS_ALL invoice() calls - each an `lncli addinvoice` child - running at the same moment (64 asks: 64 children).
// Callers not on this host have at most ZAP_MINTING_MAX invoices being made at once, on both doors together; past it the ask is refused
// (asked again a moment later it is served). The host's own tools are not limited.
export const ZAP_MINTING_MAX = 16;

/** The asker a mint is counted against: an IPv4 address as it is, an IPv6 address by its /64 (kanban #1964). */
export function askerKey(a) {
  const s = String(a || '').split('%')[0].toLowerCase();
  if (!s.includes(':')) return s;
  let t = s;
  const v4 = t.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4) { const o = v4[2].split('.').map(Number); t = `${v4[1]}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`; }
  const halves = t.split('::');
  if (halves.length > 2) return s;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return s;
  const groups = [...head, ...Array(fill).fill('0'), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

// ONLY PUBLIC RELAYS (kanban #2454): a zap request's `relays` tag is the payer's own word, and once the zap is paid the receipt is sent
// (tools/zap-address.mjs -> sendToRelay -> a WebSocket upgrade) to every URL it names - ws://127.0.0.1:8080/..., ws://169.254.169.254/...,
// a LAN host: a blind SSRF from the zap server, one 1-sat zap at a time. The callback keeps only wss:// relays on a public name (no IP
// literal, localhost, .local/.internal/..., *.ts.net) on the default port, and refuses the zap when none is left; the tool's dial also
// resolves the name and connects only to a global address (feedback-store globalLookup), so DNS rebinding cannot get past it.
export function publicRelayUrl(u) {
  const s = String(u || '');
  if (!/^wss:\/\//i.test(s)) return false;
  let url; try { url = new URL(s); } catch { return false; }
  if (url.port && url.port !== '443') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (/(^|\.)ts\.net$/.test(host)) return false;
  return publicHttpsUrl(`https://${url.host}/`);
}
// FRESH AND FOR THIS ADDRESS (kanban #2455): every paid zap's receipt carries its signed request on public relays, and the callback
// took a request of any age, made for any address - a stranger replayed ten of a player's old requests (no payment) and filled that
// key's ZAP_PENDING_PER_PAYER, so each fresh zap of the player was refused for the invoices' hour. A NIP-57 client signs the request
// right before it calls the callback: one more than ZAP_REQUEST_FRESH_S from now is refused, and so is one whose own `lnurl` tag
// names another address (with or without the optional `lnurl` query parameter).
export const ZAP_REQUEST_FRESH_S = 600;

/** What a plain (not zap) tip's invoice is hashed over (LUD-06: raw JSON, text/plain first, the address as text/identifier). */
export const addressMetadata = (name, host) => JSON.stringify([['text/plain', `Zap ${name}@${host}`], ['text/identifier', `${name}@${host}`]]);

/** Signs an unsigned event `{ kind, created_at?, tags, content }` with `secret` (BIP-340 via `curve`). */
export function signNostr(template, { secret, curve, nowS = Math.floor(Date.now() / 1000) }) {
  const e = { pubkey: toHexB(curve.pointX(secret)), created_at: template.created_at ?? nowS, kind: template.kind, tags: template.tags, content: template.content };
  e.id = eventId(e);
  e.sig = toHexB(curve.signSchnorr(hex(e.id), secret));
  return e;
}

export function serveZapAddresses({ host = '127.0.0.1', port = 0, publicHost, publicBase = null, names, secret, curve, invoice, lookup, publish,
  statePath = null, allowPrivateRelays = false, minSendable = 1000, maxSendable = 100000000, watchMs = 2000, expiryS = 3600, log = () => {} } = {}) {
  if (!publicHost) throw new Error('a Lightning address names its public host');
  if (!secret || !curve) throw new Error('a zap address signs its receipts, and was handed no key');
  const nostrPubkey = toHexB(curve.pointX(secret));
  const base = publicBase || `https://${publicHost}`;
  const verify = (sig, msg, key) => { try { return curve.verify(sig, msg, key) === true; } catch { return false; } };
  const pending = new Map();          // paymentHash -> { name, request, description, invoice, until }
  const receipts = [];
  const keepReceipt = (r) => { receipts.push(r); if (receipts.length > ZAP_RECEIPTS_KEPT) receipts.splice(0, receipts.length - ZAP_RECEIPTS_KEPT); };
  const refused = [];
  const minting = new Map();          // zap request id -> payer pubkey, whose invoice is being made right now (kanban #1514, #1683)
  const tips = new Map();             // `${asker}|${name}|${amountMsat}` -> { request, paymentHash, until }: open plain-tip invoices (kanban #1801, #1999)
  const tipMinting = new Map();       // the same key -> the mint in flight, which asks at the same moment share
  const askers = new Map();           // asker key (IPv4, IPv6 /64) -> { since, n }: fresh invoices minted for it in this window (kanban #1743, #1801, #1964)
  const letGo = new Map();            // paymentHash -> the zap let go from a full book, watched until its invoice expires (kanban #1922)
  let strangersMinting = 0;            // invoices being made right now for callers not on this host (kanban #2302)
  let strangersLooking = 0; const tipLookups = new Map();   // kanban #3311: kept tip invoices being looked up (one lookup per invoice at a time)
  let tipsAll = [];                  // kanban #3379: the plain tips among them
  let mintsAll = [];                  // when each fresh invoice for a caller not on this host was minted, the last window's (kanban #1964)
  const nowSec = () => Math.floor(Date.now() / 1000);
  // THIS HOST'S OWN TOOLS (kanban #2109, #1489 v1-refute-19-s3-1): a caller whose socket is this machine and that sent no proxy header.
  // Never read from a header: a stranger through the local proxy who names 127.0.0.1 in X-Forwarded-For (or cf-connecting-ip) is
  // counted under that address like any other asker, not exempt.
  const ownTool = (req) => {
    const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    return (peer === '127.0.0.1' || peer === '::1') && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'];
  };
  // '' when it may mint (and is counted), else why not
  const mayMint = (asker, own, plain = false) => {
    if (own) return '';
    const now = nowSec();
    const who = askerKey(asker);
    let a = askers.get(who);
    if (a && now - a.since >= ZAP_ASKER_WINDOW_S) { askers.delete(who); a = null; }
    if (a && a.n >= ZAP_MINTS_PER_ASKER) return `at most ${ZAP_MINTS_PER_ASKER} invoices per ${ZAP_ASKER_WINDOW_S / 60} minutes from one address`;
    mintsAll = mintsAll.filter((t) => now - t < ZAP_ASKER_WINDOW_S);
    if (mintsAll.length >= ZAP_MINTS_ALL) return `this Lightning address mints at most ${ZAP_MINTS_ALL} invoices per ${ZAP_ASKER_WINDOW_S / 60} minutes; try again later`;
    // kanban #3838: the window's last ZAP_MINTS_FRESH are for askers that minted nothing in it yet
    if (a && a.n > 0 && mintsAll.length >= ZAP_MINTS_ALL - ZAP_MINTS_FRESH) return `this Lightning address is busy; at most ${ZAP_MINTS_ALL - ZAP_MINTS_FRESH} invoices per ${ZAP_ASKER_WINDOW_S / 60} minutes go to addresses that asked before; try again later`;
    tipsAll = tipsAll.filter((t) => now - t < ZAP_ASKER_WINDOW_S);
    if (plain && tipsAll.length >= ZAP_TIPS_ALL) return `this Lightning address mints at most ${ZAP_TIPS_ALL} plain tip invoices per ${ZAP_ASKER_WINDOW_S / 60} minutes; try again later`;
    if (!a) {
      if (askers.size >= ZAP_ASKERS_KEPT) for (const [k, v] of askers) if (now - v.since >= ZAP_ASKER_WINDOW_S) askers.delete(k);
      if (askers.size >= ZAP_ASKERS_KEPT) return 'too many addresses are asking here; try again later';   // a live window is never dropped
      a = { since: now, n: 0 }; askers.set(who, a);
    }
    a.n++;
    mintsAll.push(now);
    if (plain) tipsAll.push(now);
    return '';
  };
  // PARSED ONCE PER OPEN ZAP (kanban #2989, audit nostr r1-3): every callback parsed every open zap's kept description (a 9734 of several KB
  // each, ~2,100 open) before any bound, so one replayed request stalled the zap server; the id and payer a callback compares are kept per entry
  const requestMemo = new WeakMap();
  const requestOf = (p) => {
    let r = requestMemo.get(p);
    if (!r) { try { const j = JSON.parse(p.description); r = { id: j && j.id, pubkey: j && j.pubkey }; } catch { r = {}; } requestMemo.set(p, r); }
    return r;
  };
  const owed = new Map();             // receipt id -> { receipt, relays: [relay still owed a send] } (kanban #2249)
  let loadedOwed = [];
  if (statePath && existsSync(statePath)) {
    try {
      const st = JSON.parse(readFileSync(statePath, 'utf8'));
      for (const p of st.pending || []) pending.set(p.paymentHash, p);
      loadedOwed = Array.isArray(st.owed) ? st.owed : [];
      for (const p of st.letGo || []) letGo.set(p.paymentHash, p);
    } catch { /* a bad file starts empty */ }
  }
  let saveTimer = null;
  const save = () => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!statePath) return;
    writeFileSync(`${statePath}.tmp`, JSON.stringify({ pending: [...pending.values()], letGo: [...letGo.values()], owed: [...owed.values()] }));
    renameSync(`${statePath}.tmp`, statePath);
  };
  // the owed list changes once per send: written at most once a second, not on every answer
  const saveSoon = () => { if (!statePath || saveTimer) return; saveTimer = setTimeout(() => { saveTimer = null; save(); }, 1000); saveTimer.unref(); };

  // PUBLISH LANES (kanban #2249, #2261): host -> { queue: [{ receipt, relay, tries, payer, seq }], flying }
  // PROVEN PER RELAY URL, SLOW SENDS LEAVE THE RESERVE, NOTHING SHED UNSENT (kanban #2362, #2371, #2376, #1489 a45-refute-17-s2):
  // - `proven` is keyed by the exact relay URL (normalized), not by host: a stranger's wss:// (or other path) URL to an honest
  //   relay's host:port fails on its own and no longer unproves the honest ws:// URL. The per-host concurrency cap stays per host.
  // - a proven send still in flight after ZAP_PUBLISH_SLOW_MS is moved to the unproven pool at once (its URL marked not proven):
  //   proven-then-silent relays cannot hold the reserved slots for the whole timeout, and a send to a proven URL may start while
  //   at most ZAP_PUBLISH_PARALLEL - ZAP_PUBLISH_RESERVED unproven sends count against the total, so the reserve stays free.
  // - over ZAP_PUBLISH_QUEUED waiting sends nothing is settled unsent: the send of the payer key with the most waiting sends (the
  //   newest on a tie) is PARKED - still owed, still in the state file - and queued again when there is room. Only past
  //   ZAP_PUBLISH_PARKED parked sends is one given up (logged), again the most numerous payer's newest.
  // A LANE IS ONE SOCKET, AND ITS HEAD DOES NOT HOLD A PROVEN SEND (kanban #2398, #2399, #1489 a45-refute-17-s3):
  // - the lane key is hostname + effective port (80 for ws:/http:, 443 for wss:/https: when the URL leaves it out): URL.host drops a
  //   default port, so ws://relay.x/ and wss://relay.x/ (two sockets) shared one lane and its per-host cap, and a stranger's silent
  //   port-80 URLs held the honest wss:// relay.
  // - pump() no longer judges a lane by its head: it takes the lane's first send that may start now, so a proven URL's send starts
  //   from the reserve whatever unproven sends stand before it in the queue. A lane caps proven and unproven sends apart (each
  //   ZAP_PUBLISH_PER_HOST at once), so unproven sends to a host never take the slots of a proven URL on that host.
  const lanes = new Map();
  const proven = new Map();           // relay URL -> true when its last send answered within ZAP_PUBLISH_SLOW_MS (a bounded ring)
  const retries = new Set();
  const slowTimers = new Set();
  const parked = [];                  // sends owed but waiting outside the lanes (kanban #2362)
  let flying = 0, flyingUnproven = 0, queued = 0, seq = 0, closed = false;
  const UNPROVEN_SLOTS = ZAP_PUBLISH_PARALLEL - ZAP_PUBLISH_RESERVED;
  const DEFAULT_PORT = { 'ws:': '80', 'http:': '80', 'wss:': '443', 'https:': '443' };
  const hostOf = (relay) => {
    try {
      const u = new URL(relay);
      if (!u.hostname) return String(relay);
      return `${u.hostname.toLowerCase()}:${u.port || DEFAULT_PORT[u.protocol] || ''}`;
    } catch { return String(relay); }
  };
  const urlOf = (relay) => { try { return new URL(relay).href; } catch { return String(relay); } };
  const payerOf = (receipt) => {
    try { const d = receipt.tags.find((t) => t[0] === 'description'); return String(JSON.parse(d[1]).pubkey || ''); } catch { return ''; }
  };
  const lane = (host) => { let l = lanes.get(host); if (!l) { l = { queue: [], flying: 0, flyingGood: 0, flyingBad: 0 }; lanes.set(host, l); } return l; };
  const settle = (job) => {           // this relay is no longer owed a send for this receipt
    const o = owed.get(job.receipt.id);
    if (!o) return;
    o.relays = o.relays.filter((r) => r !== job.relay);
    if (!o.relays.length) owed.delete(job.receipt.id);
    saveSoon();
  };
  const markUrl = (url, ok) => { proven.delete(url); proven.set(url, ok); if (proven.size > HOSTS_KEPT) proven.delete(proven.keys().next().value); };
  const roomFor = (good) => (good
    ? (flying - flyingUnproven) + Math.min(flyingUnproven, UNPROVEN_SLOTS) < ZAP_PUBLISH_PARALLEL
    : flying < ZAP_PUBLISH_PARALLEL && flyingUnproven < UNPROVEN_SLOTS);
  const pump = () => {
    if (closed) return;
    while (parked.length && queued < ZAP_PUBLISH_QUEUED) { const job = parked.shift(); lane(job.host).queue.push(job); queued++; }
    let moved = true;
    while (moved && queued) {
      moved = false;
      for (const [host, l] of [...lanes]) {          // each lane in turn, one send each pass
        if (!roomFor(true)) break;
        if (!l.queue.length) { if (!l.flying) lanes.delete(host); continue; }
        const roomGood = l.flyingGood < ZAP_PUBLISH_PER_HOST;
        const roomBad = l.flyingBad < ZAP_PUBLISH_PER_HOST && roomFor(false);
        if (!roomGood && !roomBad) continue;
        let i = -1, good = false;           // the lane's first send that may start now (kanban #2398)
        for (let k = 0; k < l.queue.length; k++) {
          const g = proven.get(l.queue[k].url) === true;
          if (g ? roomGood : roomBad) { i = k; good = g; break; }
        }
        if (i < 0) continue;
        const job = l.queue.splice(i, 1)[0]; queued--;
        lanes.delete(host); lanes.set(host, l);   // to the back of the turn
        start(l, job, good);
        moved = true;
      }
    }
  };
  const start = (l, job, good) => {
    const url = job.url;
    const run = { good };
    flying++; l.flying++; if (good) l.flyingGood++; else { flyingUnproven++; l.flyingBad++; }
    const t0 = Date.now();
    let slow = null;
    if (good) {                       // still in flight after SLOW_MS: no longer proven, out of the reserve (kanban #2371)
      slow = setTimeout(() => {
        slowTimers.delete(slow); slow = null;
        if (!run.good) return;
        run.good = false; flyingUnproven++; l.flyingGood--; l.flyingBad++; markUrl(url, false);
        log(`publish ${job.receipt.id.slice(0, 16)} -> ${job.relay} slow; that relay is not proven`);
        pump();
      }, ZAP_PUBLISH_SLOW_MS);
      slow.unref(); slowTimers.add(slow);
    }
    Promise.resolve().then(() => publish(job.receipt, [job.relay]))
      .then(() => { markUrl(url, Date.now() - t0 < ZAP_PUBLISH_SLOW_MS); settle(job); },
        (e) => {
          markUrl(url, false);
          job.tries++;
          if (job.tries >= ZAP_PUBLISH_TRIES) { log(`publish ${job.receipt.id.slice(0, 16)} -> ${job.relay} given up after ${job.tries} tries: ${e && e.message}`); settle(job); return; }
          log(`publish ${job.receipt.id.slice(0, 16)} -> ${job.relay} failed (${e && e.message}); again later`);
          const t = setTimeout(() => { retries.delete(t); push(job); pump(); }, ZAP_PUBLISH_RETRY_MS * 2 ** (job.tries - 1));
          t.unref(); retries.add(t);
        })
      .finally(() => {
        if (slow) { clearTimeout(slow); slowTimers.delete(slow); }
        flying--; l.flying--; if (run.good) l.flyingGood--; else { flyingUnproven--; l.flyingBad--; }
        pump();
      });
  };
  // the send to put aside: of the payer key with the most sends in `jobs`, its newest (the newest overall on a tie)
  const pick = (jobs) => {
    const count = new Map();
    for (const j of jobs) count.set(j.payer, (count.get(j.payer) || 0) + 1);
    let worst = null;
    for (const j of jobs) {
      if (!worst) { worst = j; continue; }
      const cj = count.get(j.payer), cw = count.get(worst.payer);
      if (cj > cw || (cj === cw && j.seq > worst.seq)) worst = j;
    }
    return worst;
  };
  const push = (job) => {
    if (job.seq === undefined) { job.seq = ++seq; job.payer = payerOf(job.receipt); }
    if (job.host === undefined) { job.host = hostOf(job.relay); job.url = urlOf(job.relay); }
    lane(job.host).queue.push(job); queued++;
    while (queued > ZAP_PUBLISH_QUEUED) {     // park (not shed) the most numerous payer's newest send (kanban #2362)
      const all = []; for (const l of lanes.values()) for (const j of l.queue) all.push(j);
      const out = pick(all);
      const l = lanes.get(out.host);
      l.queue.splice(l.queue.indexOf(out), 1); queued--;
      parked.push(out);
    }
    while (parked.length > ZAP_PUBLISH_PARKED) {
      const out = pick(parked);
      parked.splice(parked.indexOf(out), 1);
      log(`publish ${out.receipt.id.slice(0, 16)} -> ${out.relay} given up: ${ZAP_PUBLISH_PARKED} sends are parked, most of them that payer's`);
      settle(out);
    }
  };
  const enqueuePublish = (receipt, relays) => {
    if (typeof publish !== 'function') return;
    const named = relaySet(relays);   // a request naming both hosts of the game's relay sends to it once (kanban #2916)
    owed.set(receipt.id, { receipt, relays: named });
    for (const relay of named) push({ receipt, relay, tries: 0 });
    saveSoon();
    pump();
  };
  for (const o of loadedOwed) {       // a restart sends what it still owed
    if (o && o.receipt && typeof o.receipt.id === 'string' && Array.isArray(o.relays) && o.relays.length) {
      keepReceipt(o.receipt);
      enqueuePublish(o.receipt, o.relays);
    }
  }

  async function watch() {
    const nowS = nowSec();
    for (const [hash, p] of [...pending, ...letGo]) {
      let got;
      try { got = await lookup({ name: p.name, paymentHash: hash }); } catch (e) {
        log(`lookup ${hash.slice(0, 16)} failed: ${e.message}`);
        // AN EXPIRED ZAP LND NO LONGER KNOWS LEAVES THE BOOK TOO (kanban #4242, audit #4138 q92-longrun-faucet-1): a lookup that threw skipped the
        // expiry, so an invoice lnd forgot (its GC, a restored or replaced node) stayed open for good - counted against ZAP_PENDING_PER_PAYER, the
        // payer refused for good, one lncli child per entry every pass. Past its expiry it now goes when lnd says it has no such invoice, and after
        // ZAP_LOOKUP_GRACE_S past it whatever the lookup says (an invoice cannot be paid after its expiry)
        const unknown = /unable to locate invoice|not found|no such invoice/i.test(String(e && e.message));
        const book = pending.get(hash) === p ? pending : letGo.get(hash) === p ? letGo : null;
        if (book && (p.until < nowS && unknown || p.until + ZAP_LOOKUP_GRACE_S < nowS)) { book.delete(hash); save(); log(`zap ${hash.slice(0, 16)} expired unpaid (its invoice not looked up)`); }
        continue;
      }
      // where it is now: it may have been let go, or receipted by another look, meanwhile (kanban #1743, #1922)
      const book = pending.get(hash) === p ? pending : letGo.get(hash) === p ? letGo : null;
      if (!book) continue;
      // the zap leaves its book as its receipt enters owed, in paid()'s one write (kanban #2249)
      if (got && got.settled) { book.delete(hash); await paid(hash, p, got, nowS); }
      else if (p.until < nowS) { book.delete(hash); save(); log(`zap ${hash.slice(0, 16)} expired unpaid`); }
    }
  }
  async function paid(hash, p, got, nowS) {
    const receipt = signNostr(zapReceiptTemplate({ request: JSON.parse(p.description), description: p.description, invoice: p.invoice,
      preimage: got.preimage || null, paidAtS: got.settledAtS || nowS }), { secret, curve });
    keepReceipt(receipt);
    enqueuePublish(receipt, p.relays);   // not awaited: no receipt waits on another zap's relays (kanban #1828, #2249)
    pending.delete(hash); save();        // one write: the zap leaves pending as its receipt enters owed (kanban #2249)
    log(`zap paid ${p.name} ${hash.slice(0, 16)} -> receipt ${receipt.id.slice(0, 16)}`);
  }
  // A FULL BOOK GIVES WAY (kanban #1743) - BUT NOTHING OPEN IS DROPPED (kanban #1922): the oldest open zap moves to `letGo`, which
  // watch() keeps looking up until its invoice expires; it also gets one look at once, so a payment landing now is receipted now.
  function letGoOldest() {
    const first = pending.entries().next();
    if (first.done) return false;
    const [hash, p] = first.value;
    pending.delete(hash);
    letGo.set(hash, p);
    log(`zap ${hash.slice(0, 16)} let go from the full book: watched until it expires`);
    (async () => {
      try {
        const got = await lookup({ name: p.name, paymentHash: hash });
        if (got && got.settled && letGo.get(hash) === p) { letGo.delete(hash); await paid(hash, p, got, nowSec()); }   // paid() writes once (kanban #2249)
      } catch (e) { log(`last lookup ${hash.slice(0, 16)} failed: ${e.message}`); }
    })();
    return true;
  }
  let busy = false;
  const timer = setInterval(() => { if (busy) return; busy = true; watch().finally(() => { busy = false; }); }, watchMs);
  timer.unref();

  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', ...OPEN }); res.end(JSON.stringify(body)); };
      const refuse = (reason) => { refused.push(reason); if (refused.length > ZAP_REFUSED_KEPT) refused.splice(0, refused.length - ZAP_REFUSED_KEPT); return json(200, { status: 'ERROR', reason }); };
      if (req.method === 'OPTIONS') { res.writeHead(204, { ...OPEN, 'access-control-allow-methods': 'GET' }); return res.end(); }
      let u; try { u = new URL(req.url, 'http://local'); } catch { return json(400, { status: 'ERROR', reason: 'that request target is no URL' }); }   // kanban #3048: `GET //[` ended the process
      const m = u.pathname.match(/^(?:\/\.well-known)?\/lnurlp\/([a-z0-9._-]+)(\/cb)?$/);
      if (req.method !== 'GET' || !m || !names.includes(m[1])) return json(404, { status: 'ERROR', reason: 'no such address here' });
      const name = m[1];
      const asker = askerAddress(req), own = ownTool(req);
      const metadata = addressMetadata(name, publicHost);
      if (!m[2]) {
        return json(200, { tag: 'payRequest', callback: `${base}/lnurlp/${name}/cb`, metadata, minSendable, maxSendable,
          commentAllowed: ZAP_COMMENT_MAX, allowsNostr: true, nostrPubkey });
      }
      const said = u.searchParams.get('amount') || '';
      if (!/^\d{1,15}$/.test(said)) return refuse('the amount is a whole number of millisatoshi');
      const amountMsat = BigInt(said);
      if (amountMsat < BigInt(minSendable) || amountMsat > BigInt(maxSendable)) return refuse(`${amountMsat} msat is outside ${minSendable}..${maxSendable}`);
      const description = u.searchParams.get('nostr');
      let zap = null;
      if (description !== null) {
        let request;
        try { request = JSON.parse(description); } catch { return refuse('the nostr parameter is not a JSON event'); }
        const stands = zapRequestStands(request, { amountMsat, verify });
        if (!stands.ok) return refuse(stands.why);
        // only public wss:// relays get the receipt (kanban #2454); `allowPrivateRelays` is for tests on a local relay
        const relays = allowPrivateRelays ? stands.relays : stands.relays.filter(publicRelayUrl);
        if (!relays.length) return refuse('the zap request names no public wss:// relay');
        // THE ADDRESS'S OWN URL (LUD-16: https://host/.well-known/lnurlp/name), or the pay request's under the public base -
        // measured live: with the callback under a path (/zap) the request's lnurl names the host's well-known URL, not the base's
        const lnurl = u.searchParams.get('lnurl');
        const ours = [`https://${publicHost}/.well-known/lnurlp/${name}`, `${base}/.well-known/lnurlp/${name}`, `${base}/lnurlp/${name}`]
          .map((x) => lnurlFor(x).toLowerCase());
        if (lnurl && !ours.includes(lnurl.toLowerCase())) return refuse('that lnurl is not this address');
        const tagged = (request.tags || []).find((t) => Array.isArray(t) && t[0] === 'lnurl');
        if (tagged && !ours.includes(String(tagged[1]).toLowerCase())) return refuse('that zap request is for another address');
        if (Math.abs(request.created_at - Math.floor(Date.now() / 1000)) > ZAP_REQUEST_FRESH_S) return refuse('that zap request is not fresh; sign it again');
        zap = { request, relays };
        // ONE SIGNED ZAP REQUEST, ONE OPEN INVOICE (kanban #1514): a request already invoiced and still open gets that invoice again
        // (the same name and amount) and is refused otherwise; a new one waits for room under the caps.
        const open = [...pending.values(), ...letGo.values()].map((p) => [p, requestOf(p)]);
        const same = open.find(([, r]) => r.id === request.id);
        if (same) {
          if (same[0].name === name && same[0].amountMsat === String(amountMsat) && same[0].until >= nowSec()) return json(200, { pr: same[0].invoice, routes: [] });
          return refuse('that zap request is already invoiced');
        }
        if (minting.has(request.id)) return refuse('that zap request is being invoiced; ask again');
        // the payer's open zaps AND the ones being minted for it now (kanban #1683)
        const fromPayer = open.filter(([, r]) => r.pubkey === request.pubkey).length + [...minting.values()].filter((k) => k === request.pubkey).length;
        if (fromPayer >= ZAP_PENDING_PER_PAYER) return refuse('too many open zaps from that key');
        if (minting.size >= ZAP_PENDING_MAX) return refuse('too many zaps are being invoiced here; try again later');
        // every open zap is watched until it expires (kanban #1922): with the book and the let-go room both full, a new one waits
        if (pending.size + letGo.size + minting.size >= ZAP_PENDING_MAX + ZAP_LET_GO_MAX) return refuse('the book of open zaps is full; try again later');
        const stranger = !own;   // kanban #2302 with #2109: only this node's own loopback tool is no stranger
        if (stranger && strangersMinting >= ZAP_MINTING_MAX) return refuse('too many invoices are being made here at once; try again in a moment');
        const no = mayMint(asker, own);
        if (no) return refuse(no);
        minting.set(request.id, request.pubkey);
        if (stranger) strangersMinting++;
        let made;
        try { made = await invoice({ name, amountMsat, descriptionHash: hex(sha256hex(description)), expiryS }); }
        // kanban #4337 (audit #4138 n90-privacy-nostr-1): lncli's own error text (paths, macaroon, LND's RPC address and state) is logged, not answered
        catch (e) { try { log(`no invoice was made: ${String(e && e.message).slice(0, 300)}`); } catch { /* the log's */ } return refuse('no invoice could be made here right now: try again later'); }
        finally { minting.delete(request.id); if (stranger) strangersMinting--; }
        while (pending.size >= ZAP_PENDING_MAX && letGoOldest()) { /* kanban #1743 */ }
        pending.set(made.paymentHash, { paymentHash: made.paymentHash, name, description, relays: zap.relays, invoice: made.request,
          amountMsat: String(amountMsat), until: nowSec() + expiryS });
        save();
        log(`zap invoice ${name} ${amountMsat} msat ${made.paymentHash.slice(0, 16)} from ${zap.request.pubkey.slice(0, 16)}`);
        return json(200, { pr: made.request, routes: [] });
      }
      const comment = u.searchParams.get('comment');
      if (comment && comment.length > ZAP_COMMENT_MAX) return refuse(`a comment is at most ${ZAP_COMMENT_MAX} characters`);
      // A PLAIN TIP (kanban #1801): its invoice is hashed over the address's metadata only, so one of the same name and amount, still
      // open and unpaid, serves the next tipper as well as a new one would.
      const key = `${own ? asker : askerKey(asker)}|${name}|${amountMsat}`;   // one asker's own invoice only (kanban #1999)
      const kept = tips.get(key);
      if (kept && kept.until - nowSec() >= expiryS / 2) {
        // ONE LOOKUP PER KEPT INVOICE AT A TIME (kanban #3311, audit nostr a5-2-1): each callback GET ran its own lookup - an `lncli lookupinvoice`
        // child on the node - so one stranger's burst of GETs for one amount forked one child per connection, unbounded. Concurrent GETs of one
        // kept invoice now share one lookup, and a stranger's distinct lookups in flight are bounded as its mints are (ZAP_MINTING_MAX)
        let look = tipLookups.get(kept.paymentHash);
        if (!look) {
          if (!own && strangersLooking >= ZAP_MINTING_MAX) return refuse('too many invoices are being checked here at once; try again in a moment');
          if (!own) strangersLooking++;
          look = Promise.resolve().then(() => lookup({ name, paymentHash: kept.paymentHash }))
            .finally(() => { tipLookups.delete(kept.paymentHash); if (!own) strangersLooking--; });
          tipLookups.set(kept.paymentHash, look);
        }
        let got = null;
        try { got = await look; } catch (e) { log(`lookup ${kept.paymentHash.slice(0, 16)} failed: ${e.message}`); }
        if (got && !got.settled && tips.get(key) === kept) return json(200, { pr: kept.request, routes: [] });
      }
      if (tips.get(key) === kept) tips.delete(key);
      let mint = tipMinting.get(key);
      if (!mint) {
        const stranger = !own;   // kanban #2302 with #2109: only this node's own loopback tool is no stranger
        if (stranger && strangersMinting >= ZAP_MINTING_MAX) return refuse('too many invoices are being made here at once; try again in a moment');
        const no = mayMint(asker, own, true);   // kanban #3379: a plain tip
        if (no) return refuse(no);
        if (stranger) strangersMinting++;
        mint = invoice({ name, amountMsat, descriptionHash: hex(sha256hex(metadata)), expiryS }).then((made) => {
          tips.delete(key);
          tips.set(key, { request: made.request, paymentHash: made.paymentHash, until: nowSec() + expiryS });
          while (tips.size > ZAP_TIPS_KEPT) tips.delete(tips.keys().next().value);
          log(`tip invoice ${name} ${amountMsat} msat ${made.paymentHash.slice(0, 16)}`);
          return made;
        }).finally(() => { tipMinting.delete(key); if (stranger) strangersMinting--; });
        tipMinting.set(key, mint);
      }
      let made;
      try { made = await mint; } catch (e) { try { log(`no invoice was made: ${String(e && e.message).slice(0, 300)}`); } catch { /* the log's */ } return refuse('no invoice could be made here right now: try again later'); }   // kanban #4337
      return json(200, { pr: made.request, routes: [] });
    });
    server.on('error', reject);
    server.listen(port, host, () => resolve({ port: server.address().port, nostrPubkey, pending, letGo, receipts, refused, watch,
      close: () => new Promise((r) => { closed = true; clearInterval(timer); for (const t of retries) clearTimeout(t); for (const t of slowTimers) clearTimeout(t); if (saveTimer) save(); server.close(r); }) }));
  });
}
