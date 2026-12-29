// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HEAD-TO-HEAD ROUND, FROM THE PAGE: the player's hidden move, its reveal to the round's seats after entry
// close, and the reveals the seats hold - for any head-to-head game; which moves a game has, and what beats what, are the
// game's own (its client and its decide adapter). The commitment is the protocol's (arena-protocol head-to-head.js); the
// entry itself is built and handed over as a market pick's is (join.js entryFor, market.js submitPick), with `commit` set.
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { revealProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { lockSetCertificateStands, LOCK_SET_WINDOW_MS, LOCK_SET_FINAL_AFTER_MS } from '../../arena-protocol/src/lock-set.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';

const h2hHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const h2hBytes = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));   // kanban #4381

// EVERY SEAT ANSWER HERE IS READ UNDER A DEADLINE AND A SIZE CAP (kanban #2053, #1489 v1-refute-18-s3; the page copy of #1507 carryReveals,
// #1685/#1870 peer-body.js): a bare fetch + r.json() under Promise.all waited for every seat, and a browser fetch has no timeout - one
// seat answering 200 and trickling its body held revealsOfRound (and so index.html `reveals` and the RPS client's refresh) forever, and
// one streaming a huge body was buffered whole into the tab. A seat past the deadline or the cap now counts as silent.
export const H2H_SEAT_MS = 5000;
// (kanban #1644) 2.0's earlier name for the same deadline
export const H2H_SEAT_ASK_MS = H2H_SEAT_MS;
export const H2H_REVEALS_CAP = 65536 + 64 * 1024;   // 64 KiB + 1 KiB per entry for 64 entries; a head-to-head round holds two
const H2H_TEXT_CAP = 4096;                          // a POST /reveal refusal is one line

// The body of `r` as text, at most `cap` bytes (more throws), read chunk by chunk; a response without a stream (a test fetcher) is read
// whole by its own text()/json(), still under the caller's deadline.
async function cappedText(r, cap) {
  const reader = r && r.body && typeof r.body.getReader === 'function' ? r.body.getReader() : null;
  if (!reader) {
    if (typeof r.text === 'function') { const t = await r.text(); if (t.length > cap) throw new Error('answer too large'); return t; }
    return JSON.stringify(await r.json());
  }
  const parts = []; let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > cap) throw new Error('answer too large');
      parts.push(value);
    }
  } catch (e) { try { await reader.cancel(); } catch { /* gone */ } throw e; }
  const all = new Uint8Array(n); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}

// `work(signal)` under `ms`: aborts the fetch it started and rejects at the deadline even if the fetcher ignores the signal.
function withDeadline(ms, work) {
  const ctl = new AbortController(); let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => { ctl.abort(new Error('seat too slow')); no(new Error('seat too slow')); }, ms); });
  return Promise.race([work(ctl.signal), late]).finally(() => clearTimeout(timer));
}

/** A move and a fresh 32-byte salt to hide it with; `random(n)` is the page's CSPRNG. */
export function hiddenMove(move, random) {
  if (!Number.isInteger(move) || move < 0 || move > 255) throw new Error('a move is a byte');
  return { move, salt: random(32) };
}

/** The commitment an entry into `roundId` under session key `sessionPubkey` names for that hidden move. */
export function moveCommitment({ roundId, sessionPubkey, move, salt }) {
  return headToHeadCommit({ roundId, entryKey: sessionPubkey, move, salt });
}

/** kanban #4381: the session key's signer for a reveal, from its PKCS#8 (hex, as the page keeps it) - WebCrypto Ed25519; null when none is given. */
export function revealSignerOfPkcs8(pkcs8Hex, subtle = globalThis.crypto && globalThis.crypto.subtle) {
  if (!/^[0-9a-f]+$/i.test(String(pkcs8Hex || '')) || !subtle) return null;
  let key = null;
  return async (digest) => {
    if (!key) key = await subtle.importKey('pkcs8', h2hBytes(String(pkcs8Hex)), { name: 'Ed25519' }, false, ['sign']);
    return new Uint8Array(await subtle.sign({ name: 'Ed25519' }, key, digest));
  };
}

/** The reveal to every seat: POST /reveal?entry= { move, salt }. Answers each seat's status. */
// `identity`: { key, sig } (identity.js identityProofFor) - the tab's identity on this entry, for a score across rounds
// `sign` (kanban #4381, ruling #4439 (a)): the entry's session key's async signer (digest -> 64 bytes); with `roundIdHex` the reveal carries `proof`, its
// signature over (round, entry, move, salt) - a seat takes no unsigned reveal of a round of version 40 or later. No signer: sent as before.
export async function revealMove({ entryIdHex, move, salt, nodes, identity = null, fetcher = fetch, timeoutMs = H2H_SEAT_MS, roundIdHex = null, sign = null }) {
  const saltHex = salt instanceof Uint8Array ? h2hHex(salt) : String(salt);
  let proof = null;
  if (typeof sign === 'function' && roundIdHex) {
    try { const sg = await sign(revealProofDigest({ roundId: h2hBytes(roundIdHex), entryId: h2hBytes(entryIdHex), move, salt: h2hBytes(saltHex) })); proof = sg && sg.length === 64 ? h2hHex(sg) : null; } catch { proof = null; }
  }
  const body = JSON.stringify({ move, salt: saltHex, ...(identity ? { identity } : {}), ...(proof ? { proof } : {}) });
  return Promise.all(nodes.map(async (node) => {
    try {
      return await withDeadline(timeoutMs, async (signal) => {
        const r = await fetcher(`${String(node).replace(/\/+$/, '')}/reveal?entry=${entryIdHex}`, { method: 'POST', body, signal });
        if (r.status === 200 || r.status === 201) { try { r.body && r.body.cancel && await r.body.cancel(); } catch { /* gone */ } return { node, status: r.status, why: null }; }
        let why = '';
        try { why = (await cappedText(r, H2H_TEXT_CAP)).trim(); } catch (e) { why = e.message; }
        return { node, status: r.status, why };
      });
    } catch (e) { return { node, status: 0, why: e.message }; }
  }));
}

// ONE SERVER, ONE VOTE (kanban #2709, #1489 r4-h2h-3; the page's rule of #2329/#2364): the node list comes from the join link, so one seat named
// twice ('http://evil' and 'http://evil/', two paths or a trailing dot of one host) was two votes here and outvoted the honest seat. Each
// address is asked once (its normalized spelling) and every host is one vote: its addresses settle among themselves (the answer most of
// them give, none on a tie). The quorum is two hosts, one for a round whose seats all sit on one host.
export const h2hSeatKey = (n) => { const t = String(n).trim().replace(/\/+$/, ''); try { const u = new URL(t); return (u.origin + u.pathname).replace(/\/+$/, ''); } catch { return t; } };
export const h2hHostKey = (n) => { try { const u = new URL(String(n).trim()); if (u.hostname) return u.hostname.toLowerCase().replace(/\.+$/, ''); } catch { /* not a URL */ } return h2hSeatKey(n); };
export function seatsByHost(nodes) {
  const listed = [], seen = new Set();
  for (const n of nodes || []) { const k = h2hSeatKey(n); if (!seen.has(k)) { seen.add(k); listed.push(n); } }
  const hostOf = listed.map(h2hHostKey);
  return { listed, hostOf, hosts: [...new Set(hostOf)] };
}
// one host's word from its addresses' answers (values compared as strings): the one most of them give, none on a tie
const hostWord = (vals) => {
  const c = new Map(); for (const v of vals) if (v !== undefined) c.set(v, (c.get(v) || 0) + 1);
  const r = [...c].sort((a, b) => b[1] - a[1]);
  return r.length && (r.length === 1 || r[0][1] > r[1][1]) ? r[0][0] : undefined;
};

/** Every reveal the round's seats hold, merged by entry: { [entryIdHex]: move }. */
// A MOVE COUNTS ONLY WHEN THE SEATS AGREE ON IT (kanban #1489): the merge was last-answer-wins, so one seat answering late with
// an opponent's move changed flipped the provisional verdict the page shows before any seat signs. Each seat now gives one
// vote per entry; an entry's move is the one at least two seats (or every seat, on a one-seat list) name, and more seats than
// name any other move. A tie, or a move only one seat of several names, leaves the entry undecided here.
// `committee` (kanban #4842): the round's seats (hex keys, as the page keeps them in its hidden record); with it a move needs so many listed addresses
// that two of the committee's seats are among them (addressesForShare, #3593). Without one: as before
export async function revealsOfRound({ roundIdHex, nodes, fetcher = fetch, timeoutMs = H2H_SEAT_MS, committee = null }) {
  const { listed, hostOf, hosts } = seatsByHost(nodes);   // kanban #2709: each address once, each host one vote
  const said = new Map();   // host -> Map(entry -> [move per address])
  await Promise.all(listed.map(async (node, ni) => {
    try {
      const j = await withDeadline(timeoutMs, async (signal) => {
        const r = await fetcher(`${String(node).replace(/\/+$/, '')}/reveals?round=${roundIdHex}`, { signal });
        if (!r.ok) { try { r.body && r.body.cancel && await r.body.cancel(); } catch { /* gone */ } return null; }
        return JSON.parse(await cappedText(r, H2H_REVEALS_CAP));
      });
      const mine = new Map();   // this seat's one move per entry: the first it lists
      for (const x of (j && Array.isArray(j.reveals) ? j.reveals : [])) {
        if (Number.isInteger(x.move) && typeof x.entry === 'string' && !mine.has(x.entry)) mine.set(x.entry, x.move);
      }
      if (!said.has(hostOf[ni])) said.set(hostOf[ni], new Map());
      const h = said.get(hostOf[ni]);
      for (const [entry, move] of mine) { if (!h.has(entry)) h.set(entry, []); h.get(entry).push(move); }
    } catch { /* a seat that is down says nothing */ }
  }));
  const votes = new Map();   // entry -> Map(move -> hosts naming it)
  const named = new Map();   // entry -> Map(move -> listed addresses naming it) (kanban #3829)
  for (const h of said.values()) for (const [entry, moves] of h) {
    if (!named.has(entry)) named.set(entry, new Map());
    const a = named.get(entry); for (const v of moves) a.set(v, (a.get(v) || 0) + 1);
    const move = hostWord(moves); if (move === undefined) continue;
    if (!votes.has(entry)) votes.set(entry, new Map());
    const m = votes.get(entry); m.set(move, (m.get(move) || 0) + 1);
  }
  const need = Math.min(2, hosts.length);
  // TWO ADDRESSES, NOT ONE, ON A ONE-HOST LIST (kanban #3829, audit r40-h2h-1): the live seats sit on one tunnel host, so need was 1 and the host's
  // word was the plurality of the addresses that answered a move - in a protocol-28 round the honest seats serve none before the certified lock set,
  // so one seat of seven serving a made-up opponent move was the agreed move. A move now also needs two listed addresses naming it (one on a one-seat list)
  // PATHS OF A BOX THAT IS NO SEAT ARE NOT SEATS (kanban #4842, audit wf20-f0-pat-h2h-1, the way around #4277): addresses are counted per path, so a link
  // naming the five seats behind one host plus two boxes of three paths each won 2 hosts to 1 and 6 addresses to 5 with no seat at all. With the round's
  // committee of n seats, at most n listed addresses are seats: a move needs the addresses beyond n plus two (addressesForShare, as #3593 counts them)
  const needAddresses = Math.max(Math.min(2, listed.length), addressesForShare(listed.length, Array.isArray(committee) ? committee : null, Math.min(2, listed.length)));
  const out = {};
  for (const [entry, m] of votes) {
    const ranked = [...m].sort((a, b) => b[1] - a[1]);
    // NOR AGAINST MORE ADDRESSES (kanban #4277, audit #4138 q92-collusion-client-2): the live seats share one host, so two colluding seats on
    // their own hosts won 2 host votes to 1 against five honest seats naming the real move. A move is taken only when no other move is named
    // by as many listed addresses too; a split between hosts and addresses reads as no move yet
    const byAddr = named.get(entry), top = byAddr.get(ranked[0][0]) || 0;
    if (ranked[0][1] >= need && (ranked.length === 1 || ranked[0][1] > ranked[1][1])
      && top >= needAddresses && [...byAddr].every(([v, n]) => v === ranked[0][0] || n < top)) out[entry] = ranked[0][0];
  }
  return out;
}

// THE CERTIFIED LOCK SET (protocol 28, kanban #2561, ruling #2116 (b)): in a paying head-to-head round of protocol 28 no seat takes a reveal
// before the round's committee has certified, at its threshold, the set of entries whose stake it saw locked before the close - and the
// page reveals only once it has seen that certificate itself. Without one by the close + 3 s the round is VOID: every stake comes back.
export const H2H_LOCK_SET_POLL_MS = 150;
export const H2H_REVEAL_WAIT_MS = 25000;   // kanban #2861: was 6 s
const h2hFromHex = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));

/**
 * What the round's seats say of its lock set, once: { required (true / false / null: nobody answered), certified: { entries, atMs } | null,
 * void }. A certificate counts only if it stands against `committee` (hex keys, the round's seats the page dealt its stake to) under
 * `verify` (BIP-340); without a committee, only one at least two seats serve with the same entries (one seat on a one-seat list).
 */
// THE CERTIFICATE'S THRESHOLD AS THE SEATS COUNT IT (arena-node lock-set-book.js #threshold): the committee table, else a majority of the
// committee - a round seated by 6 (a 7-slot round with one seat gone) has no row in receiptsNeeded, and every reveal of such a protocol-28
// table threw "no committee threshold for 6 slots" in the page, the house bot and tn4-rps-paid.mjs (kanban #2658, measured 2026-11-14 21:47Z)
/** Clock slack past the seats' final point before a page takes VOID (kanban #2984). */
export const H2H_VOID_SLACK_MS = 1000;
/** How far past its own deadline a page keeps waiting while the seats still say "certifying" (kanban #4249: the page's clock may run ahead of theirs). */
export const H2H_CLOCK_SKEW_MS = 60000;
export const lockSetThreshold = (n) => { try { return receiptsNeeded(n); } catch { return Math.floor(n / 2) + 1; } };

// HOW MANY LISTED ADDRESSES MUST SAY A THING SO THAT `share` OF THE COMMITTEE'S n SEATS ARE AMONG THEM (kanban #3593): at most n of the listed
// addresses are seats, so the addresses beyond n - names or paths of one box - are added to the share. The per-host count (#3307) stays beside it:
// paths of one box are one host, names of one box are addresses beyond n. Without a committee: 0 (the per-host count alone, as before)
export const addressesForShare = (listed, committee, share) => {
  const n = committee && committee.length ? committee.length : 0;
  return n ? Math.min(listed, Math.max(0, listed - n) + share) : 0;
};
/** How long one ask of the lock set waits for the seats still out once a majority answered (kanban #3025). */
export const H2H_STRAGGLER_MS = 500;
// A SEAT'S ANSWER IN ITS FORM (kanban #6537): a field that is not what a seat sends is left out here, so nothing read later can throw
const lockAnswerOf = (x) => (x && typeof x === 'object' ? { required: x.required === true, void: x.void === true,
  certificate: typeof x.certificate === 'string' && /^[0-9a-f]+$/.test(x.certificate) ? x.certificate : null,
  entries: Array.isArray(x.entries) && x.entries.every((e) => typeof e === 'string') ? x.entries : null,
  certifiedAtMs: typeof x.certifiedAtMs === 'number' || typeof x.certifiedAtMs === 'string' ? x.certifiedAtMs : null } : null);
// `prefer` (kanban #4372, audit #4138 h2h a10-2-2): this page's entry. A seat that signed both sides of a split served the page alone a second standing
// certificate without the player, first; every other seat held the one with it, so the page never revealed and was signed FORFEIT. With `prefer`,
// a standing certificate naming that entry ends the ask early; one that does not is kept as the answer only if no seat serves one that does.
export async function lockSetOfSeats({ roundIdHex, nodes, committee = null, verify = null, entryCloseMs, fetcher = fetch, timeoutMs = H2H_SEAT_ASK_MS, stragglerMs = H2H_STRAGGLER_MS, prefer = null }) {
  const { listed, hostOf, hosts } = seatsByHost(nodes);   // kanban #2709: each address once; an unsigned set counts one vote per host
  // THE FIRST CERTIFICATE THAT STANDS ENDS THE ASK (kanban #3025, audit h2h r2-1): every seat was awaited before any answer was looked at, so one
  // seat answering just inside the 5 s deadline held each poll - and the reveal - up to ~9 s past a certificate the page already had. With a
  // committee to check against, an answer whose certificate stands is taken as it arrives; the seats still in flight are not waited for
  const stands = (x) => {
    if (!x || !x.certificate || !(committee && committee.length && typeof verify === 'function')) return null;
    try {
      const st = lockSetCertificateStands(h2hFromHex(x.certificate), { roundId: h2hFromHex(roundIdHex), committee, threshold: lockSetThreshold(committee.length),
        entryCloseMs: BigInt(entryCloseMs), verify });
      return st.ok ? st : null;
    } catch { return null; }
  };
  const said = new Array(listed.length).fill(null);
  let early = null, straggle = null, earlyOther = null;   // kanban #4372: a standing certificate without `prefer`, kept while the rest answer
  // BY HOST, NOT BY ADDRESS (kanban #3307, audit h2h-a5-2-1): a join link naming the seats plus nine paths of one box made the box's instant answers a
  // majority of the listed addresses, so every poll ended H2H_STRAGGLER_MS after them and an honest seat slower than that was never heard. The
  // straggler rule starts once a majority of HOSTS answered (each host one vote, as #2709 counts them)
  // A MAJORITY OF THE COMMITTEE, NOT OF THE NAMES (kanban #3593, audit h2h-a7-3-1, the gap in #3307): a hostname costs nothing, so one box under nine
  // DNS names was nine hosts, its instant answers a majority of them, and the cut again shut out honest seats answering in 600 ms. With a committee
  // of n seats the cut also waits until so many addresses answered that a majority of the n is among them (addressesForShare)
  const answeredHosts = new Set(), hostMajority = Math.floor(hosts.length / 2) + 1;
  const addressMajority = addressesForShare(listed.length, committee, committee && committee.length ? Math.floor(committee.length / 2) + 1 : 0);
  let answeredAddresses = 0;
  await new Promise((done) => {
    let left = listed.length;
    if (!left) { done(); return; }
    listed.forEach(async (node, i) => {
      try {
        // kanban #2658 (2.0): 1.9's reading (h2hAsk / h2hJson are not defined on this branch)
        said[i] = await withDeadline(timeoutMs, async (signal) => {
          const r = await fetcher(`${String(node).replace(/\/+$/, '')}/lock-set?round=${roundIdHex}`, { signal, cache: 'no-store' });
          if (!r.ok) { try { r.body && r.body.cancel && await r.body.cancel(); } catch { /* gone */ } return null; }
          return lockAnswerOf(JSON.parse(await cappedText(r, H2H_REVEALS_CAP)));
        });
      } catch { said[i] = null; }
      if (!early) { const st = stands(said[i]); if (st) { const c = { entries: st.entries, atMs: st.atMs };
        if (!prefer || st.entries.includes(String(prefer))) { early = c; done(); } else if (!earlyOther) earlyOther = c; } }
      answeredHosts.add(hostOf[i]); answeredAddresses++;
      if (--left === 0) done();
      // a majority of the seats' hosts answered: the rest get H2H_STRAGGLER_MS more, then this ask ends with what came (the next poll asks all again)
      else if (!straggle && answeredHosts.size >= hostMajority && answeredAddresses >= addressMajority) straggle = setTimeout(done, stragglerMs);
    });
  });
  if (straggle) clearTimeout(straggle);
  if (early) return { required: true, certified: early, void: false, voids: 0 };
  if (earlyOther) return { required: true, certified: earlyOther, void: false, voids: 0, ...(prefer ? { without: true } : {}) };
  const answered = said.filter((x) => x && typeof x === 'object');
  if (!answered.length) return { required: null, certified: null, void: false };
  if (!answered.some((x) => x.required === true)) return { required: false, certified: null, void: false };
  // ONE SEAT'S UNSIGNED "REQUIRED" IS NOT THE ROUND'S (kanban #4630, audit d0-page-h2h-1, the way around #4152): in a free round the page keeps no
  // committee, and one seat of seven answering a bare { required: true } made the page wait "certifying" until it gave up as VOID - no reveal posted,
  // the honest player FORFEIT. With nothing to check a certificate against, a lock set is required only when more than half of the listed addresses
  // say so; else the reveal is posted to every seat (revealUntilFinal), and each seat takes or refuses it by its own lock set, as #4152 does
  if (!(committee && committee.length && typeof verify === 'function') && answered.filter((x) => x.required === true).length * 2 <= listed.length)
    return { required: false, certified: null, void: false };
  let certified = null;
  const byEntries = new Map();
  const byHost = new Map();   // entries key -> hosts serving it (unsigned path)
  for (const [i, x] of said.entries()) {
    if (!x || typeof x !== 'object') continue;
    if (!x.certificate) continue;
    if (committee && committee.length && typeof verify === 'function') {
      const st = stands(x);
      if (st) { certified = { entries: st.entries, atMs: st.atMs }; break; }
    } else if (x.entries) {
      const k = [...x.entries].sort().join(',');
      if (!byHost.has(k)) byHost.set(k, new Set());
      byHost.get(k).add(hostOf[i]);
      byEntries.set(k, byHost.get(k).size);
      if (byEntries.get(k) >= Math.min(2, hosts.length)) { certified = { entries: [...x.entries].sort(), atMs: Number(x.certifiedAtMs) || null }; break; }
    }
  }
  // kanban #2984: how many listed addresses said VOID - one seat's unsigned word is not the round's
  // kanban #3307: counted once per host (its addresses' word, hostWord), so one box under many paths is one VOID, not nine
  const voidOf = new Map();
  for (const [i, x] of said.entries()) if (x && typeof x === 'object') { if (!voidOf.has(hostOf[i])) voidOf.set(hostOf[i], []); voidOf.get(hostOf[i]).push(x.void === true ? 'void' : 'not'); }
  const voids = [...voidOf.values()].filter((v) => hostWord(v) === 'void').length;
  // kanban #3593: and how many addresses said it, for the committee's share (addressesForShare)
  const voidAddresses = said.filter((x) => x && typeof x === 'object' && x.void === true).length;
  return { required: true, certified, void: !certified && voids > 0, voids: certified ? 0 : voids, voidAddresses: certified ? 0 : voidAddresses };
}

/**
 * REVEAL ONCE THE LOCK SET IS CERTIFIED (the page's reveal in a round of protocol 28; a round below it is revealed at once, as before).
 * Asks the seats every H2H_LOCK_SET_POLL_MS; `onWait(state)` is told 'certifying' while it waits. Answers revealMove's seats with
 * { certified }, or { void: true } / { notCertified: true } with why - never a reveal before a certificate this page checked.
 */
export async function revealWhenCertified({ roundIdHex, entryIdHex, move, salt, nodes, identity = null, committee = null, verify = null, entryCloseMs, sign = null,
  fetcher = fetch, now = () => Date.now(), timeoutMs = H2H_SEAT_ASK_MS, onWait = null, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  // HOW LONG A PAGE WAITS FOR BUSY SEATS (kanban #2861, the owner's playtest 2026-11-15: at load ~43 the certificate came ~15 s after the close; the
  // page gave up at close + 9 s and showed "Not revealed - you lose" while the opponent revealed): a seat's VOID after the window still ends the
  // wait at once; with none, a late certificate opens the reveal up to close + LOCK_SET_WINDOW_MS + H2H_REVEAL_WAIT_MS
  const giveUpAt = Number(entryCloseMs) + LOCK_SET_WINDOW_MS + H2H_REVEAL_WAIT_MS;
  // THE DEVICE'S CLOCK ALONE DOES NOT VOID THE ROUND (kanban #4249, audit #4138 q92-longrun-h2h-1): a page 30 s fast reached giveUpAt ~2 s before the
  // seats' own close while every seat still said "certifying", returned VOID without revealing, and the seats certified at close + 2.9 s: FORFEIT.
  // Past giveUpAt the page keeps asking while seats still answer "certifying" (none said VOID), up to H2H_CLOCK_SKEW_MS more; the reveal's own
  // deadline moves with it
  let revealUntil = giveUpAt;
  // the reveal to every listed seat (each address once, seatsByHost #2709), posted again every poll to each whose answer is not final, until
  // each gave a final one or the reveal's deadline passed (#3015, #3154, #3204 below)
  const revealUntilFinal = async () => {
    const { listed } = seatsByHost(nodes);
    let seats = await revealMove({ entryIdHex, move, salt, nodes: listed, identity, fetcher, timeoutMs, roundIdHex, sign });
    const askAgain = (x) => x.status === 0 || x.status === 404 || x.status === 408 || x.status === 425 || x.status === 429 || x.status >= 500
      || (x.status === 409 && /not certified yet|ask again|try again/i.test(String(x.why || '')));
    while (now() <= revealUntil) {
      const again = seats.filter(askAgain);
      if (!again.length) break;
      await sleep(H2H_LOCK_SET_POLL_MS);
      const more = await revealMove({ entryIdHex, move, salt, nodes: again.map((x) => x.node), identity, fetcher, timeoutMs, roundIdHex, sign });
      seats = seats.map((x) => more.find((m) => m.node === x.node) || x);
    }
    return seats;
  };
  for (;;) {
    const got = await lockSetOfSeats({ roundIdHex, nodes, committee, verify, entryCloseMs, fetcher, timeoutMs, prefer: entryIdHex });   // kanban #4372
    // "NOT REQUIRED" IS ASKED AGAIN TOO (kanban #3593, audit h2h-a7-3-1 (b)): it is any address's unsigned word, and one box under nine DNS names
    // saying it made the page post its reveal once and return - the honest seats' "not certified yet - ask again shortly" was never followed up
    // (FORFEIT). The reveal is now posted to every listed seat until each gave a final answer, as a certified one is (#3015, #3204)
    if (got.required === false) return { seats: await revealUntilFinal(), certified: null };
    if (got.certified) {
      // AN UNSIGNED SET NEVER KEEPS THIS PAGE'S REVEAL BACK (kanban #4152, audit #4138 q90-page-h2h-3): with no committee to check a certificate
      // (a free round: the page keeps none), one seat's made-up {required, entries: [the opponent]} counted as certified on a one-host list, the
      // page posted no reveal and the honest player was signed FORFEIT. Without a checked certificate the move is posted to every seat, as for a
      // round that needs none: each seat takes it or refuses it by its own lock set
      if (!got.certified.entries.includes(String(entryIdHex)) && !(committee && committee.length && typeof verify === 'function'))
        return { seats: await revealUntilFinal(), certified: null };
      if (!got.certified.entries.includes(String(entryIdHex))) return { seats: [], notCertified: true, why: 'your entry is not in the round\'s certified lock set: it is not played, its stake comes back' };
      // NOT DONE WHILE THE SEATS ASK AGAIN (kanban #3015, audit h2h r1-1, measured 2026-11-19: a seat one signature ahead served its certificate
      // to the page first; every honest seat answered the one post 409 "not certified yet - ask again shortly", only that seat held the move,
      // and at the decide it served its reveals without it - the honest player FORFEIT). The seats that said so (or did not answer) are asked
      // again every poll until a threshold of seats hold the move or the reveal's deadline passes.
      // ONE HOST, ONE HOLDER; EVERY ANSWER THAT IS NOT FINAL IS ASKED AGAIN (kanban #3154, #3161, refute of #3015): the holders were counted per
      // address against lockSetThreshold(addresses), so one seat named under eight spellings of its host ('http://s0', 'http://S0', 'http://s0.',
      // 'http://s0/a' ...) filled the threshold by itself and the honest seats' "not certified yet" was never followed up; and only status 0 and
      // that 409 were asked again, so an honest seat briefly busy (503 "try again", 429, or 404 before the entry reached it) was dropped. Now
      // each address is posted once (seatsByHost, #2709), a host holds the move when any of its addresses took it, the threshold is the
      // committee's (lockSetThreshold(committee.length), at most the hosts the page can ask) or else a threshold of the hosts, and every
      // answer but a final one (a reveal taken, or a refusal that will not change: not in the lock set, a reveal that does not stand) is
      // asked again every poll until the threshold holds or the reveal's deadline passes.
      // NO HOLDER COUNT DECIDES WHEN TO STOP (kanban #3204, #3210, refute of #3154): counting holders per hostname capped the threshold at the
      // hosts, and the live seats all sit on one tunnel host (tn4.bitcoin-arena.io/guardian-1..7) - need was 1, the first seat a signature
      // ahead ended the loop and the six that said "not certified yet" were never posted again; and a stranger's keyless box under five DNS
      // names in the link filled a threshold of five "hosts" on the first post. A 201 from an address proves nothing about who holds the move,
      // so it is no reason to stop asking a seat whose answer is not final: every listed seat (each address once, seatsByHost #2709) is posted
      // again every poll until each one has given a final answer (a reveal taken, or a refusal that will not change) or the reveal's deadline
      // passes.
      return { seats: await revealUntilFinal(), certified: got.certified };
    }
    // ONE SEAT'S VOID IS NOT FINAL (kanban #2798, #1489 r21-h2h-1): `void` is any seat's unsigned word, and a seat that said it on the first
    // poll - while the honest seats were still certifying - made the page skip its reveal and forfeit a round the others played. Before the
    // seats' own certifying window has passed the page keeps asking; a certificate it checked wins whenever it comes, and it gives up only
    // after the window (the seats void a set they could not certify by then) or past its own deadline
    // NOT ON ONE SEAT'S VOID, NOT BEFORE THE SEATS' OWN FINAL POINT (kanban #2984, audit h2h r1-1): the seats take and assemble the set until
    // close + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS and say VOID only from then; a page that stopped at close + 3 s on one seat's
    // void skipped its reveal of a set the honest seats certified at close + 3.5 s and FORFEIT. A VOID now ends the wait only past that
    // point (plus a second of clock slack) and only when more seats said it than a committee's dishonest share can (n - threshold + 1);
    // else the page keeps asking until its own deadline
    const n = committee && committee.length ? committee.length : seatsByHost(nodes).listed.length;
    const { listed, hosts } = seatsByHost(nodes);
    const voidsNeeded = Math.max(1, Math.min(hosts.length, n - lockSetThreshold(n) + 1));   // kanban #3307: voids are counted per host
    // kanban #3593: and by address, the addresses beyond the committee's n added - nine DNS names of one box are nine addresses beyond the seats
    const voidAddressesNeeded = addressesForShare(listed.length, committee, n - lockSetThreshold(n) + 1);
    const at = now();
    const windowOver = at > Number(entryCloseMs) + LOCK_SET_WINDOW_MS + LOCK_SET_FINAL_AFTER_MS + H2H_VOID_SLACK_MS;
    // NOT ON ONE SEAT'S VOID PAST giveUpAt EITHER (kanban #4591, audit wf20 d0-pat-h2h-1, gap in #4249): got.void is any one host's unsigned word,
    // and seatsCertifying was required && !got.void - so past giveUpAt (a device clock ~30 s fast, or seats certifying slowly) one hostile seat's
    // { void: true } ended the wait at once, skipping the voidsNeeded rule of #2798 / #2984, while the six honest seats still certified: never
    // revealed, FORFEIT. The seats count as certifying until the voids reach the committee's share (per host and per address)
    const voidsCounted = got.void === true && got.voids >= voidsNeeded && (got.voidAddresses || 0) >= voidAddressesNeeded;
    const seatsCertifying = got.required === true && !voidsCounted;
    if (at > giveUpAt && seatsCertifying) revealUntil = giveUpAt + H2H_CLOCK_SKEW_MS;
    if ((voidsCounted && windowOver) || (at > giveUpAt && !seatsCertifying)
      || at > giveUpAt + H2H_CLOCK_SKEW_MS) return { seats: [], void: true, why: 'the round\'s lock set was not certified by its close + 3 s: the round is VOID, every stake comes back' };
    if (onWait) { try { onWait('certifying'); } catch { /* the page's own */ } }
    await sleep(H2H_LOCK_SET_POLL_MS);
  }
}
