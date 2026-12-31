// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT THAT WAS AWAY FETCHES THE ENTRIES IT MISSED, WHILE ENTRY IS OPEN (kanban #7865). An entry is handed on once (entry-relay.js), and a seat
// that was away then held nothing of it: with three of seven away no threshold signed the run, and the winner was not paid. So while entry is open
// the seat reads which entries its peers hold, fetches each one it lacks with its handout, and posts both to its own ordinary doors, as a peer's
// hand-on does: every check of a client's entry runs, so one holder is enough and no trust is added.
// NOTHING FROM THE ENTRY CLOSE ON (kanban #1216): a player could enter at four seats, play, and add the fifth only when he won.
import { request as httpsRequest } from 'node:https';
import { peerBytesUpTo } from './peer-body.js';
import { entryReadBytes } from '../../arena-protocol/src/audit-answers.js';
import { ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import { decodeEntryContract, entryId as idOfEntry } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { decodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { RELAY_HEADER } from './entry-relay.js';

export const IDS_MOST = 4096;                   // of one round, in one answer
export const IDS_MAX_BYTES = IDS_MOST * 32;
export const TAKE_MOST = 256;                   // entries fetched in one look
export const UNSERVED_MOST = 1024;              // ids counted against one node a round: each node has its own room
export const BARREN_LOOKS = 8;                  // looks in a row in which a node handed over nothing, after which its naming keeps no look going
const LAST_MINUTE_MS = 60_000;   // before the close every look that finds something lacking is followed by another
export const HOLDERS_MOST = 4;                  // peers asked for one id in one look
// one look ends after this, whatever is left to the close: it holds one of the few slots of the locks' pull, which other rounds wait for
export const LOOK_MS = 20000;
// a door that says 402 or 409 may take the entry minutes later (a seat just started: the round not seated yet, its funding not read): 32 looks, about 6 minutes
const PASSING = 1 / 16;
// what a barren look counts, in quarters: one whose copies the own door only put off (402, 409, 429, 5xx) counts one, so it too ends after 32 looks
const BARREN = 4, PUT_OFF = 1, BARREN_MOST = BARREN_LOOKS * BARREN;
const UNSERVED_TRIES = 2, AT_ONCE = 4, WAIT_MS = 3000, KEPT_MS = 2000, HANDOUT_MAX_BYTES = 64 * 1024;

const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const notNow = (status) => status === 429 || status >= 500;
const drop = async (r) => { try { await r.body?.cancel(); } catch { /* gone */ } };

/**
 * THIS SEAT'S OWN DOOR: posts to the address its server listens on, so every check of a client's post runs. Answers the status. A seat that serves
 * TLS itself is asked over loopback without checking the certificate, which names its public host: the other end is this process.
 */
export function ownDoor(server, tls, fetcher = (...a) => globalThis.fetch(...a)) {
  return (path, body, headers) => {
    const { address: at, port } = server.address();
    const url = `${tls ? 'https' : 'http'}://${at === '0.0.0.0' ? '127.0.0.1' : at === '::' ? '[::1]' : at.includes(':') ? `[${at}]` : at}:${port}${path}`;
    const signal = AbortSignal.timeout(WAIT_MS * 3);
    if (!tls) return fetcher(url, { method: 'POST', body, headers, signal }).then(async (r) => { await drop(r); return r.status; });
    return new Promise((done, fail) => {
      const q = httpsRequest(url, { method: 'POST', headers: { ...headers, 'content-length': body.length }, rejectUnauthorized: false, agent: false, signal },
        (r) => { r.on('error', fail).on('end', () => done(r.statusCode)).resume(); });
      q.on('error', fail).end(body);
    });
  };
}

/** THE ANSWER OF GET /entry-ids: the ids of a round's entries, 32 bytes each, or null for a round not held. Kept 2 s a round. */
export function entryIdsDoor(round, nowMs = () => Date.now()) {
  const kept = new Map();   // round hex -> { atMs, bytes }
  return (rid) => {
    if (rid.length !== 32) return null;
    const k = toHex(rid), t = nowMs(), had = kept.get(k);
    if (had && t - had.atMs < KEPT_MS) return had.bytes;
    if (!round.get(rid)) return null;
    for (const [key, v] of kept) { if (t - v.atMs < KEPT_MS) break; kept.delete(key); }   // oldest first
    let ids = round.entriesOf(rid).map(({ entryId }) => entryId);
    if (ids.length > IDS_MOST) ids = shuffle(ids).slice(0, IDS_MOST);
    const bytes = Buffer.concat(ids.map((e) => Buffer.from(e)));
    kept.delete(k); kept.set(k, { atMs: t, bytes });
    return bytes;
  };
}

// the ids one peer names. A 404 is an older seat without this path (or a round it does not hold): its view as before (seatView)
async function idsOf(fetcher, viewOf, base, roundHex) {
  const r = await fetcher(`${base}/entry-ids?round=${roundHex}`, { signal: AbortSignal.timeout(WAIT_MS) });
  if (r.status === 404) { await drop(r); return [...await viewOf(base, roundHex)].filter((e) => /^[0-9a-f]{64}$/.test(e)); }
  if (!r.ok) { await drop(r); throw new Error(`${r.status}`); }
  const b = Buffer.from(await peerBytesUpTo(r, IDS_MAX_BYTES));
  if (b.length % 32) throw new Error('not a list of ids');
  return Array.from({ length: b.length / 32 }, (_, i) => b.toString('hex', i * 32, i * 32 + 32));
}

// entry and handout from one holder, each checked against what was asked for (the handout's id is the entry's vssSharesRef, as POST /handout
// names it); throws if it cannot serve them
// `waitMs` is what a request may still take. An error with `cut` got no answer: the peer's silence ('peer'), the look's end ('look'), or it was
// not reached or the connection dropped ('dropped'); or the peer said "not now" ('busy': 429 and every 5xx)
async function fetchFrom(fetcher, base, id, roundHex, waitMs) {
  const get = async (path, cap) => {
    const ms = waitMs(), signal = AbortSignal.timeout(ms);
    let r;
    try {
      r = await fetcher(`${base}${path}`, { signal });
      if (r.status !== 200) { await drop(r); throw Object.assign(new Error(`${r.status}`), notNow(r.status) ? { cut: 'busy' } : {}); }
      return { bytes: await peerBytesUpTo(r, cap), headers: r.headers };
    } catch (e) {
      if (signal.aborted) throw Object.assign(new Error('no answer in time'), { cut: ms < WAIT_MS ? 'look' : 'peer' });
      // a body that breaks off is a dropped connection too; one that is past its cap is the peer's answer (peer-body.js)
      if (!r || (r.status === 200 && !/ past \d/.test(e.message))) throw Object.assign(new Error(e.message), { cut: 'dropped' });
      throw e;
    }
  };
  const e = await get(`/entry?id=${id}`, entryReadBytes());
  const c = decodeEntryContract(e.bytes);
  if (toHex(idOfEntry(c)) !== id || toHex(c.roundId) !== roundHex) throw new Error('not the entry asked for');
  const h = await get(`/handout?id=${toHex(c.vssSharesRef)}`, HANDOUT_MAX_BYTES);
  if (toHex(handoutId(decodeHandout(new Uint8Array(h.bytes)))) !== toHex(c.vssSharesRef)) throw new Error('not the handout of that entry');
  return { entry: e.bytes, proof: e.headers.get(ENTRY_PROOF_HEADER), handout: h.bytes };
}

/** `keyOf` of takeMissedEntries from [{ url, key }] (committeePeerKeys): every key that announces the address, or null. */
export function keyByAddress(list) {
  const at = new Map();
  for (const { url, key } of list) { const base = String(url).replace(/(?<!\/)\/+$/, ''); at.set(base, [...new Set([...(at.get(base) || []), key])]); }
  return (base) => at.get(base) ?? null;
}

/**
 * ONE LOOK. Takes the entries of `rid` that a peer names and this seat neither holds nor voided, through `door` (ownDoor).
 * `unserved` (node -> id -> strikes) is kept by the caller for the round. A STRIKE COUNTS AGAINST ONE NODE, FOR ONE ID: 1 when it answers that it can
 * not serve it, or this seat's door refuses its copy (402 and 409: PASSING); silence, a dropped connection, 429 and 5xx are none. A node with two is
 * not asked for that id any more, and an id is wanted while a peer that names it has fewer: what one peer says never counts against what another holds.
 * THE NODE, NOT ITS ADDRESS: `keyOf` (base -> the keys that announce it, or null: then the address stands for itself), so a node that announces a
 * new address before a look starts no new count. AN ADDRESS STANDS FOR ALL ITS KEYS: a strike counts for each, and it is out for an id only when each
 * has two. So a struck node that announces an honest holder's address does not take that holder out.
 * FRUITLESS LOOKS END: a look in which a node was asked for an entry and handed over none (silent, dropped, not now, can not serve it, refused by the
 * own door) is a barren look of that node (`unserved.barren`), whatever ids it named; an entry taken from it sets the count back to 0. After
 * BARREN_LOOKS its naming alone makes no id lacking, except in the last minute before the close. It is still asked when a look runs anyway, the caller's look in the last minute too. What the
 * look's own end cut off counts nothing.
 * Answers { asked, answered, lacking }: peers asked, peers whose list was read, and the ids still to be had at a next look.
 */
export async function takeMissedEntries({ rid, peers, keyOf = () => null, now, closeMs, held, voided, door, viewOf, unserved, stopped = () => false,
  fetcher = (...a) => globalThis.fetch(...a), log = console.log }) {
  const out = { asked: 0, answered: 0, lacking: 0 };
  const close = Number(closeMs), started = Number(now());
  const open = () => !stopped() && Number(now()) < close;
  if (!peers.length || !open()) return out;
  const roundHex = toHex(rid);
  out.asked = peers.length;
  const views = await Promise.all(peers.map((base) => idsOf(fetcher, viewOf, base, roundHex).catch(() => null)));
  out.answered = views.filter(Boolean).length;
  const holders = new Map();   // id -> the peers that name it
  views.forEach((ids, i) => {
    // a peer counts once for an id, however often it names it
    for (const id of new Set(ids || [])) { const at = holders.get(id); if (at) at.push(peers[i]); else holders.set(id, [peers[i]]); }
  });
  const who = (base) => keyOf(base) ?? [base];   // the nodes at an address
  const barren = (unserved.barren ||= new Map());   // node -> its barren looks since the last entry taken from it: for each quarter the address it was asked at
  const struck = (node, id) => (unserved.get(node)?.get(id) || 0) >= UNSERVED_TRIES;
  const hasRoom = (node, id) => { const of = unserved.get(node); return !of || of.has(id) || of.size < UNSERVED_MOST; };
  const unstruck = (base, id) => who(base).some((node) => !struck(node, id));
  const room = (base, id) => who(base).some((node) => !struck(node, id) && hasRoom(node, id));
  const fruitful = (base) => who(base).some((node) => (barren.get(node)?.length || 0) < BARREN_MOST);
  const wanted = (id) => { const e = Buffer.from(id, 'hex'); return !held(e) && !voided(e) && holders.get(id).some((b) => unstruck(b, id)); };
  // AN ID THAT CANNOT BE COUNTED ANY MORE (the room of every peer that could still be asked for it is full) is drawn only behind the others and does
  // not count as lacking: so the looks end
  const countable = (id) => holders.get(id).some((b) => room(b, id));
  // drawn in turn from n+1 rows: what several peers name (most first, ties at random: a true entry stands at several nodes) and each peer's own
  // list at random. So neither one peer's long list nor what two peers agree to name crowds out what another names
  const draw = new Set();
  for (const first of [true, false]) {
    const mine = (id) => wanted(id) && countable(id) === first;
    const several = shuffle([...holders.keys()].filter((id) => holders.get(id).length > 1 && mine(id))).sort((a, b) => holders.get(b).length - holders.get(a).length);
    const rows = [several.reverse(), ...views.map((ids) => shuffle((ids || []).filter(mine)))];   // each popped from the end
    for (let more = true; more && draw.size < TAKE_MOST;) {
      more = false;
      for (const l of rows) {
        let id = l.pop();
        while (id !== undefined && draw.has(id)) id = l.pop();
        if (id !== undefined && draw.size < TAKE_MOST) { draw.add(id); more = true; }
      }
    }
  }
  // half of what is left until the close stays for the locks' pull that follows (kanban #7861): slow holders may not use it up
  const until = started + Math.min((close - started) / 2, LOOK_MS);
  const over = () => Number(now()) >= until;
  const waitMs = () => Math.max(1, Math.ceil(Math.min(WAIT_MS, until - Number(now()))));
  // peer -> requests of this look it did not answer within WAIT_MS or dropped, and those it answered: after two misses, and more misses than answers, it is
  // not asked any more in this look. An honest peer that drops a request now and then stays
  const silent = new Map(), spoke = new Map(), plus = (m, base) => m.set(base, (m.get(base) || 0) + 1);
  const gone = (base) => (silent.get(base) || 0) >= 2 && silent.get(base) > (spoke.get(base) || 0);
  let taken = 0;
  const post = (path, body, proof) => door(path, body, { [RELAY_HEADER]: '1', ...(proof ? { [ENTRY_PROOF_HEADER]: proof } : {}) });
  const strike = (base, id, by = 1) => {
    for (const node of who(base)) {
      if (!hasRoom(node, id)) continue;
      let of = unserved.get(node);
      if (!of) unserved.set(node, of = new Map());
      of.set(id, (of.get(id) || 0) + by);
    }
  };
  // the peers asked in this look, those of whom the own door put a copy off, and those an entry was taken from
  const askedOf = new Set(), putOff = new Set(), gave = new Set();
  // ONE DISHONEST HOLDER DOES NOT KEEP AN ENTRY AWAY: what one holder can not serve, or the own door refuses of it, is asked of the next, and
  // counts against that holder only. A busy door ends the id for this look, not counted.
  const one = async (id) => {
    for (const base of shuffle(holders.get(id).filter((b) => !gone(b) && unstruck(b, id))).slice(0, HOLDERS_MOST)) {
      if (!open() || over()) return;   // the look's time is up and a holder is left: not counted
      if (gone(base)) continue;
      let got;
      try { got = await fetchFrom(fetcher, base, id, roundHex, waitMs); } catch (e) {
        if (e.cut === 'look') return;
        askedOf.add(base);
        plus(e.cut === 'peer' || e.cut === 'dropped' ? silent : spoke, base);
        if (!e.cut) strike(base, id);
        continue;
      }
      plus(spoke, base);
      if (!open()) return;
      let handoutStatus, status;
      try {
        handoutStatus = await post('/handout', got.handout);
        if (!open()) return;
        status = await post('/entry', got.entry, got.proof);
      } catch (e) { askedOf.add(base); putOff.add(base); throw e; }
      askedOf.add(base);
      if (status === 201 && held(Buffer.from(id, 'hex'))) { taken++; gave.add(base); return; }
      const passing = status === 402 || status === 409, later = notNow(status) || notNow(handoutStatus);
      if (status === 201 || passing || later) putOff.add(base);
      if (status === 201 || later) return;   // the door may take it at a next look
      strike(base, id, passing ? PASSING : 1);
    }
  };
  const queue = [...draw].reverse();   // popped from the end: what was drawn first is asked first
  const next = async () => {
    for (let id = queue.pop(); id !== undefined && open() && !over(); id = queue.pop()) {
      try { await one(id); } catch (e) { log(`[entry] ${id.slice(0, 16)}: ${e.message}`); }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
  // AN ENTRY TAKEN AT AN ADDRESS TWO NODES SHARE clears only what was counted there: a node at an honest holder's address does not get its own count back
  for (const base of askedOf) {
    const nodes = who(base);
    for (const node of nodes) {
      const of = barren.get(node) || [];
      if (gave.has(base)) barren.set(node, nodes.length > 1 ? of.filter((at) => at !== base) : []);
      else if (of.length < BARREN_MOST) barren.set(node, [...of, ...Array(putOff.has(base) ? PUT_OFF : BARREN).fill(base)]);
    }
  }
  if (taken) log(`[entry] ${roundHex.slice(0, 16)}: ${taken} missed entries taken from the round's other seats (kanban #7865)`);
  const late = close - Number(now()) <= LAST_MINUTE_MS;   // then an id is lacking however many barren looks its holders had
  out.lacking = [...holders.keys()].filter((id) => wanted(id) && holders.get(id).some((b) => room(b, id) && (late || fruitful(b)))).length;
  return out;
}
