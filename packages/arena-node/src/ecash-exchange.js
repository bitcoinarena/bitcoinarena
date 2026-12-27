// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// MONEY MOVED BETWEEN FEDERATIONS WITHOUT LIGHTNING (kanban #614, 2026-10-24: "Kein Lightning swap, sondern übertragen in die andere
// federation was viel schneller gehen muss"): a player whose notes are in one federation and whose round is in another hands this seat
// e-cash of the first; the seat reissues it into its own client there and hands back the same amount of its own notes of the second.
// No gateway, no invoice: two reissues, one in each federation.
//
// THE TRUST: the player's notes are taken before the seat's are given. The seat could keep them; seats are the project's own, and every
// exchange is kept here. A RETRY IS ANSWERED THE SAME (an answer lost on the way must not lose the money): the exchange is keyed by
// the hash of the e-cash handed in, and the e-cash handed out is kept with it - asked again, it is answered again, never paid twice.
// ONE AT A TIME: the seat's client directory takes one process at a time (its settle uses it too). LIMITS: `maxMsat` per exchange,
// `perHourMsat` over the last hour, both at the seat's own choice.
//
// THE STATES (kanban #1160), one enum and one transition function, each step compare-and-set, each written BEFORE the side effect it names:
//   none -> receiving   the row exists before the player's notes are reissued: a stop in the middle leaves "receiving", and the retry's
//                       AlreadyReceived is this exchange's own receive (its amount the string's, as the tool reads it back)
//   receiving -> taken  the notes are in, with what THEY carried (kanban #1936: the notes' own amount, never the client's balance change)
//                       | -> refused: the federation would not reissue them
//   taken -> sending    the payout is named (its key: the exchange id) before the seat's notes leave
//   sending -> paid     the notes out, kept. A retry in "sending" never spends blind: it reads the keyed send back from the tool's
//                       operation log (stake-lock ecash-sent); found, it is the answer; not found, the send is made then; a tool that
//                       cannot say holds the exchange and pays nothing a second time.
//   paid, refused       go nowhere.
//
// THE NOTES, NOT THE STRING (kanban #1204 RES-3): the federation reads an e-cash string case-blind and drops the bits after its last
// whole byte, so one set of notes has many spellings - and a row keyed by the spelling took a re-cased copy as a new exchange whose
// AlreadyReceived (the notes' own earlier receive) it paid again. Now (1) the row is keyed by the notes: the bytes the federation
// decodes (noteKey, Fedimint's base32 exactly), and (2) an AlreadyReceived is this exchange's own only when THIS row asked for the
// reissue before (`receive_asked`, written before each ask): a row's first ask that answers AlreadyReceived was received under another
// exchange or outside the seat, and is refused for good.
import { durably } from './store.js';
import { createHash } from 'node:crypto';

// Fedimint's base32 (fedimint-core base32.rs decode_prefixed_bytes): lowercased, the "fedimint" prefix, RFC 4648 lower-case alphabet,
// 5 bits a character, least significant first, the bits after the last whole byte dropped
const B32 = '0123456789abcdefghijklmnopqrstuv';
export function decodeEcashBytes(ecash) {
  const s = String(ecash || '').trim().toLowerCase();
  if (!s.startsWith('fedimint')) return null;
  const out = []; let buf = 0, bits = 0;
  for (const ch of s.slice('fedimint'.length)) {
    const v = B32.indexOf(ch); if (v < 0) return null;
    buf |= v << bits; bits += 5;
    while (bits >= 8) { out.push(buf & 0xff); buf >>>= 8; bits -= 8; }
  }
  return Uint8Array.from(out);
}
/** THE EXCHANGE'S KEY (kanban #1204 RES-3): sha256 of the notes' bytes; a string the federation cannot decode keys by its lowercased self. */
export function noteKey(ecash) {
  const b = decodeEcashBytes(ecash);
  return createHash('sha256').update(b ? Buffer.concat([Buffer.from('notes:'), Buffer.from(b)]) : Buffer.from(`string:${String(ecash).trim().toLowerCase()}`)).digest('hex');
}

export const EXCHANGE = Object.freeze({ RECEIVING: 'receiving', TAKEN: 'taken', SENDING: 'sending', PAID: 'paid', REFUSED: 'refused' });
export const EXCHANGE_NEXT = Object.freeze({
  NONE: [EXCHANGE.RECEIVING],
  [EXCHANGE.RECEIVING]: [EXCHANGE.TAKEN, EXCHANGE.REFUSED],
  [EXCHANGE.TAKEN]: [EXCHANGE.SENDING],
  [EXCHANGE.SENDING]: [EXCHANGE.PAID],
  [EXCHANGE.PAID]: [], [EXCHANGE.REFUSED]: [],
});

export function createEcashExchange({ db, portOf, maxMsat = 1_000_000n, perHourMsat = 20_000_000n, now = () => Date.now(), log = () => {}, halted = () => null,
  trusted = () => false }) {
  // ONLY FEDERATIONS THIS SEAT TAKES AT PAR (kanban #6747): `trusted(fedHex)`, exchange-federations.js; without it, none
  const trusts = (f) => { try { return trusted(String(f || '').toLowerCase()) === true; } catch { return false; } };
  const NOT_TAKEN = (f) => `this seat exchanges no e-cash of federation ${String(f).slice(0, 8)}: it is not on its list`;
  db.exec(`CREATE TABLE IF NOT EXISTS ecash_exchanges (
    id        TEXT PRIMARY KEY,
    from_fed  TEXT NOT NULL,
    to_fed    TEXT NOT NULL,
    in_msat   TEXT,
    out_msat  TEXT,
    out_ecash TEXT,
    state     TEXT NOT NULL,
    why       TEXT,
    made_ms   INTEGER NOT NULL
  )`);
  // kanban #1160: what the exchange asked for, and the amount the payout is named for before it leaves
  for (const col of ['want_msat', 'pay_msat']) if (!db.prepare('PRAGMA table_info(ecash_exchanges)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE ecash_exchanges ADD COLUMN ${col} TEXT`);
  // kanban #1204 RES-3: 0 on a new row until its first reissue is asked; a row from before (NULL) may have asked already
  if (!db.prepare('PRAGMA table_info(ecash_exchanges)').all().some((c) => c.name === 'receive_asked')) db.exec('ALTER TABLE ecash_exchanges ADD COLUMN receive_asked INTEGER');
  // kanban #1637: when the payout was named (TAKEN -> SENDING) - the hour counts a payout in the hour it is named, not the hour its row was made
  if (!db.prepare('PRAGMA table_info(ecash_exchanges)').all().some((c) => c.name === 'pay_ms')) db.exec('ALTER TABLE ecash_exchanges ADD COLUMN pay_ms INTEGER');
  const markAsked = db.prepare("UPDATE ecash_exchanges SET receive_asked = 1 WHERE id = ? AND state = 'receiving'");
  const get = db.prepare('SELECT * FROM ecash_exchanges WHERE id = ?');
  // an hour's spend counts what is out or on its way out, by the time its payout was named (kanban #1637; a row from before: when it was made)
  const lastHour = db.prepare("SELECT from_fed, to_fed, in_msat, out_msat, pay_msat FROM ecash_exchanges WHERE state IN ('paid', 'sending') AND COALESCE(pay_ms, made_ms) >= ?");
  // THE HOUR COUNTS WHAT LEFT A FEDERATION NET OF WHAT CAME BACK INTO IT (kanban #4698, audit 2.0 c1-outsider-custody-1): the hour added
  // every payout of every caller in both directions, so a stranger with ~1,000 sat round-tripped it A -> B -> A ... at 1:1 for free and
  // after 20 legs every honest exchange at the seat was 429 for the rest of the hour. Now each federation's payouts in the hour are offset
  // by the notes the seat TOOK in that same federation in the hour (in_msat: what the reissued notes carried, verified by the federation),
  // and only the net outflow counts: a round trip leaves the seat's holdings where they were and costs the hour nothing, while notes of one
  // federation (even a bad one) never offset payouts in another.
  function hourSpent() {
    const net = new Map();
    for (const x of lastHour.all(now() - 3_600_000)) {
      net.set(x.to_fed, (net.get(x.to_fed) || 0n) + BigInt(x.out_msat || x.pay_msat || 0));
      net.set(x.from_fed, (net.get(x.from_fed) || 0n) - BigInt(x.in_msat || 0));
    }
    let t = 0n; for (const v of net.values()) if (v > 0n) t += v;
    return t;
  }
  // what the seat owes out of its notes already: payouts named and not yet paid, notes taken whose payout is not named yet (kanban #1637)
  const owedRows = db.prepare("SELECT from_fed, state, in_msat, want_msat, pay_msat FROM ecash_exchanges WHERE to_fed = ? AND state IN ('taken', 'sending')");
  // kanban #4550: the two hour queries and the owed query read by state, not by a scan of every row ever written
  db.exec('CREATE INDEX IF NOT EXISTS ecash_exchanges_state_pay ON ecash_exchanges (state, pay_ms)');
  db.exec('CREATE INDEX IF NOT EXISTS ecash_exchanges_to_state ON ecash_exchanges (to_fed, state)');
  // A STRANGER'S MADE-UP E-CASH IS BOUNDED (kanban #4550, audit 2.0 c0-longrun-custody-1): any "fedimint" + base32 decodes, so each
  // distinct junk string wrote a row (RECEIVING, then REFUSED, kept for good) and cost a reissue run of the seat's tool, one after the other
  // on ONE queue with no cap - the table grew without end and an honest exchange waited behind every junk run. Now, for a NEW exchange only
  // (a row that exists may hold the player's notes and is never answered 4xx here, kanban #1583):
  // - a source (the asker's network, from server.js) whose new exchanges the federation refused `refusedPerSourceHour` times in its hour
  //   gets 429 before any row or tool run;
  // - a source has at most `waitingPerSource` new exchanges waiting at once, the seat at most `waitingAll`: 429 beyond, nothing written;
  // - a row closed as "not e-cash" never held notes: it is dropped a day after it was made (asked again, the tool says Invalid again).
  const refusedPerSourceHour = 32, waitingPerSource = 4, waitingAll = 64, junkKeepMs = 24 * 3_600_000;
  const refusedBy = new Map();   // source -> { n, since }
  const waitingBy = new Map();   // source -> new exchanges queued or running
  let waiting = 0, prunedMs = 0;
  const pruneJunk = db.prepare("DELETE FROM ecash_exchanges WHERE state = 'refused' AND why LIKE 'not e-cash%' AND made_ms < ?");
  let queue = Promise.resolve();
  const hex64 = /^[0-9a-f]{64}$/;
  const refuse = (status, why) => ({ ok: false, status, why });

  /** THE ONE WRITE (kanban #1160): `from` -> `to` along EXCHANGE_NEXT, compare-and-set on the state; nothing written otherwise. */
  function transition(id, from, to, fields = {}) {
    if (!(EXCHANGE_NEXT[from || 'NONE'] || []).includes(to)) return refuse(409, `an exchange does not go from ${from || 'nothing'} to ${to}`);
    const cols = Object.keys(fields);
    let c;
    // EVERY STEP ON THE DISK BEFORE THE NEXT EFFECT (kanban #1243): the receive and the send follow these writes
    return durably(db, () => {
    if (!from) {
      c = db.prepare(`INSERT OR IGNORE INTO ecash_exchanges (id, state, made_ms${cols.map((k) => `, ${k}`).join('')}) VALUES (@id, @state, @made_ms${cols.map((k) => `, @${k}`).join('')})`)
        .run({ ...fields, id, state: to, made_ms: now() });
    } else {
      c = db.prepare(`UPDATE ecash_exchanges SET state = @state${cols.map((k) => `, ${k} = @${k}`).join('')} WHERE id = @id AND state = @from`).run({ ...fields, id, state: to, from });
    }
    return c.changes === 1 ? { ok: true, state: to } : refuse(409, `that exchange is no longer ${from || 'new'} here: not moved to ${to}`);
    });
  }
  const note = (id, state, why) => db.prepare('UPDATE ecash_exchanges SET why = ? WHERE id = ? AND state = ?').run(String(why).slice(0, 300), id, state);

  async function exchange({ from, to, ecash, amountMsat, source = '' }) {
    from = String(from || '').toLowerCase(); to = String(to || '').toLowerCase();
    if (!hex64.test(from) || !hex64.test(to)) return refuse(400, 'from and to are federation ids, 32 bytes hex');
    if (from === to) return refuse(400, 'from and to are the same federation: nothing to exchange');
    if (typeof ecash !== 'string' || ecash.length < 20 || ecash.length > 200_000) return refuse(400, 'ecash is the e-cash string of federation `from`');
    let want; try { want = BigInt(amountMsat); } catch { want = -1n; }
    if (want <= 0n) return refuse(400, 'amountMsat is the amount the e-cash carries');
    // a row from before kanban #1204 is keyed by the string as it came: its retries find it there
    const legacy = createHash('sha256').update(ecash.trim()).digest('hex');
    const id = get.get(legacy) ? legacy : noteKey(ecash);
    // kanban #6747: before a row, a place in the queue or a port (a port joins the federation)
    if (!get.get(id)) for (const f of [from, to]) if (!trusts(f)) return refuse(409, NOT_TAKEN(f));
    // kanban #4550: a new exchange meets the source's refusal budget and the waiting caps at the door; a known row goes on as before
    if (get.get(id) || !decodeEcashBytes(ecash)) return enqueue({ id, from, to, ecash: ecash.trim(), want });
    const src = String(source || '').slice(0, 100), t = now();
    if (refusedBy.size > 10_000) for (const [k, v] of refusedBy) if (t - v.since >= 3_600_000) refusedBy.delete(k);
    const b = refusedBy.get(src);
    if (b && t - b.since < 3_600_000 && b.n >= refusedPerSourceHour)
      return refuse(429, `${refusedPerSourceHour} exchanges from your network were refused this hour (not e-cash of that federation): try again later`);
    if ((waitingBy.get(src) || 0) >= waitingPerSource) return refuse(429, `${waitingPerSource} exchanges from your network are waiting already: try again when they are answered`);
    if (waiting >= waitingAll) return refuse(429, 'this seat has too many exchanges waiting: try again in a minute');
    waiting++; waitingBy.set(src, (waitingBy.get(src) || 0) + 1);
    try {
      const r = await enqueue({ id, from, to, ecash: ecash.trim(), want });
      const after = get.get(id);
      if (!r.ok && after && after.state === EXCHANGE.REFUSED) {
        const c = refusedBy.get(src);
        if (!c || now() - c.since >= 3_600_000) refusedBy.set(src, { n: 1, since: now() }); else c.n++;
      }
      return r;
    } finally {
      waiting--;
      const n = (waitingBy.get(src) || 1) - 1;
      if (n > 0) waitingBy.set(src, n); else waitingBy.delete(src);
    }
  }
  function enqueue(job) {
    const run = queue.then(() => step(job));
    queue = run.catch(() => {});
    return run;
  }

  const paidAnswer = (r, again) => ({ ok: true, ...(again ? { again: true } : {}), msat: String(r.out_msat), ecash: r.out_ecash, federation: r.to_fed });

  async function step({ id, from, to, ecash, want }) {
    let r = get.get(id);
    if (r && r.state === EXCHANGE.PAID) return paidAnswer(r, true);
    // NOT E-CASH, NO ROW (kanban #2384, #2436, audit44 refute 21 s2): a string the federation's own base32 cannot read (decodeEcashBytes is
    // its decode_prefixed_bytes exactly) is never reissued anywhere - the tool fails before it reaches a guardian. Written as a RECEIVING row
    // and asked, it stayed RECEIVING with receive_asked 1 for good, and #2143 counted it as owed at the stranger's want_msat and in the hour:
    // garbage posted for free pinned the seat's balance (honest exchanges 409 "holds 0 sat free") and spent its hour (429). Refused 400
    // before anything is written; a row such a string left from before is closed REFUSED (it never held notes) and counts no more.
    if (!decodeEcashBytes(ecash)) {
      if (r && r.state === EXCHANGE.RECEIVING) transition(id, EXCHANGE.RECEIVING, EXCHANGE.REFUSED, { why: 'not e-cash: the string does not decode' });
      return refuse(400, 'that is not e-cash: the string does not decode as fedimint notes');
    }
    // A TAKEN ROW IS NEVER ANSWERED 4xx (kanban #1583, audit #1489 sm1-page-2): the page reads 400/404/409/429 as "this seat took nothing",
    // takes its notes back (Rejected - the seat holds them) and gives the exchange up as refused for good. A row whose notes this seat took or
    // may have taken (TAKEN, SENDING, RECEIVING asked before) meets a passing condition here - its client of a federation not up yet after a
    // restart, the cap lowered - with 503 "ask again"; only a new row, or a RECEIVING one never asked, may still be refused
    const holdsNotes = !!r && (r.state === EXCHANGE.TAKEN || r.state === EXCHANGE.SENDING
      || (r.state === EXCHANGE.RECEIVING && (r.receive_asked === null || r.receive_asked === undefined || Number(r.receive_asked) === 1)));
    if (!r && want > maxMsat) return refuse(409, `this seat exchanges at most ${maxMsat / 1000n} sat at a time`);
    if (r && r.state === EXCHANGE.REFUSED) return refuse(409, `federation ${r.from_fed.slice(0, 8)} did not reissue that e-cash: ${r.why || 'refused'}`);
    if (r && (r.from_fed !== from || r.to_fed !== to)) return refuse(409, 'that e-cash is in an exchange between two other federations here');
    // AN EXCHANGE BEGUN BEFORE THE LIST (kanban #6747): nothing is taken or paid for notes of a federation not on it. One whose notes are in is held, its
    // row kept - 503, never 4xx (#1583) - and goes on once the operator names that federation. Notes taken of a listed one are paid out, whatever `to` is
    if (holdsNotes && !trusts(from)) {
      note(id, r.state, `held for the operator: ${NOT_TAKEN(from)}`);
      return refuse(503, `that exchange is held, nothing paid: ${NOT_TAKEN(from)}`);
    }
    if (!holdsNotes) for (const f of [from, to]) if (!trusts(f)) return refuse(409, NOT_TAKEN(f));
    // NO NEW EXCHANGE OUT OF OR INTO A FEDERATION BEING LIQUIDATED (kanban #1244, audit 3 MONEY-3): its notes are claimed at the arbitration set,
    // and notes claimed there and exchanged here too would be paid twice. Asked before anything is written - and only for an exchange whose notes
    // this seat has not taken yet (kanban #1272, audit 4 #1257 fixesB-1): one taken before the halt (TAKEN, SENDING) is paid out, a PAID one is
    // answered again (above); refused, they stayed with the seat for good and the player was never paid
    // AN ASKED REISSUE IS FINISHED AFTER A HALT (kanban #1579, state audit 2026-11-12): a RECEIVING row that asked already (receive_asked
    // = 1, or NULL from before #1204) may hold the player's notes in the seat's client - spent at the federation, so the arbitration set
    // refuses his claim too. Refused here it stayed RECEIVING for good and nothing was paid. Such a row asks again below and takes only
    // AlreadyReceived (its own earlier reissue, from before the halt); a fresh Success after the halt is refused like a new exchange.
    let haltedWhy = null;
    if (!r || r.state === EXCHANGE.RECEIVING) {
      for (const fid of [from, to]) {
        // a halt check that cannot answer refuses (kanban #1577): read as "not halted", a liquidated federation's notes were paid twice
        let h = null; try { h = halted(String(fid || '').toLowerCase()); } catch (e) { return refuse(503, `cannot tell whether federation ${String(fid).slice(0, 16)} is being liquidated: ${e && e.message ? e.message : e}`); }
        if (h) { haltedWhy = `federation ${String(fid).slice(0, 16)} is being liquidated${Number.isInteger(h.height) ? ` (halted at ${h.height})` : ''}: its notes are claimed at the arbitration set, not exchanged here`; break; }
        // an asked RECEIVING row (holdsNotes, kanban #1583) is never refused 4xx here: it goes on to finish its reissue (#1579); a new or unasked row gets 409 below
      }
      const askedEarlier = r && (r.receive_asked === null || r.receive_asked === undefined || Number(r.receive_asked) === 1);
      if (haltedWhy && !askedEarlier) return refuse(409, haltedWhy);
    }
    const [pin, pout] = await Promise.all([portOf(from), portOf(to)]);
    if (!pin || !pout || typeof pin.ecashReceive !== 'function' || typeof pout.ecashSend !== 'function')
      return holdsNotes ? refuse(503, 'this seat\'s client of one of the two federations is not up yet and it holds your exchange: ask again with the same e-cash')
        : refuse(409, 'this seat holds no client of one of the two federations, or its tool cannot move e-cash');
    // THE SEAT CAN PAY BEFORE IT TAKES ANYTHING, and within its hour - asked before EVERY reissue, not only a new row's first (kanban #1637,
    // audit 2026-11-12 sm2 federation-1): a row left in RECEIVING by a reissue that did not answer was retried later with no check, while
    // other exchanges had spent the seat's notes in `to` meanwhile - the retry took the player's notes and the payout then failed
    if (!r || r.state === EXCHANGE.RECEIVING) {
      const w = r ? BigInt(r.want_msat || want) : want;
      const paidHour = hourSpent();   // kanban #4698: net of what came back
      let no = null;
      if (paidHour + w > perHourMsat) no = refuse(429, `this seat's exchanges for this hour are spent (${perHourMsat / 1000n} sat an hour)`);
      else {
        const owed = owedRows.all(to).reduce((t, x) => {
          if (!trusts(x.from_fed)) return t;   // held below, not paid (kanban #6747)
          if (x.state === EXCHANGE.SENDING) return t + BigInt(x.pay_msat || 0);
          const a = BigInt(x.in_msat || 0), b = BigInt(x.want_msat || x.in_msat || 0);
          return t + (a < b ? a : b);
        }, 0n);
        const holds = await pout.ecashBalance();
        const free = holds - owed;
        if (free < w) no = refuse(409, `this seat holds ${(free > 0n ? free : 0n) / 1000n} sat free in federation ${to.slice(0, 8)}: too little for ${w / 1000n} sat`);
      }
      if (no) {
        // a row whose earlier ask may have reached the federation (receive_asked 1, or a row from before #1204: NULL) is held - its notes may
        // be in already; one that never asked has taken nothing and stays RECEIVING for a later ask
        if (r && !(Number(r.receive_asked) === 0)) {
          note(id, EXCHANGE.RECEIVING, `held: ${no.why}`);
          return refuse(503, `that exchange is held, nothing paid yet: ${no.why}; ask again later with the same e-cash`);
        }
        return no;
      }
    }
    if (!r) {
      // kanban #4550: rows that never held notes ("not e-cash" refusals) are dropped after a day, at most once a minute
      if (now() - prunedMs > 60_000) { prunedMs = now(); pruneJunk.run(now() - junkKeepMs); }
      // THE RECORD FIRST (kanban #1160): the exchange exists before the player's notes are reissued
      const t = transition(id, null, EXCHANGE.RECEIVING, { from_fed: from, to_fed: to, want_msat: String(want), receive_asked: 0 });
      if (!t.ok) return t;
      r = get.get(id);
    }
    // THE PLAYER'S NOTES IN: reissued into the seat's client of `from`
    if (r.state === EXCHANGE.RECEIVING) {
      // kanban #1204 RES-3: did THIS row ask before? Written before the ask, so a stop after it still counts the ask
      const askedBefore = r.receive_asked === null || r.receive_asked === undefined || Number(r.receive_asked) === 1;
      if (!askedBefore) durably(db, () => markAsked.run(id));   // on the disk before the ask (kanban #1243)
      let got;
      try { got = await pin.ecashReceive(ecash); }
      catch (e) { note(id, EXCHANGE.RECEIVING, `the receive did not answer: ${e.message}`); return refuse(503, `federation ${from.slice(0, 8)} did not answer the reissue (${String(e.message).slice(0, 120)}); ask again with the same e-cash`); }
      let carried = null;
      if (got.state === 'Success' && haltedWhy) {
        // kanban #1579: the earlier ask never reached the federation - this reissue is new, after the halt: not exchanged
        transition(id, EXCHANGE.RECEIVING, EXCHANGE.REFUSED, { why: `reissued after the halt, held for the operator: ${haltedWhy}`.slice(0, 300) });
        log(`[exchange] ${id.slice(0, 12)}: a fresh reissue after the halt - refused, held for the operator, nothing paid`);
        return refuse(409, haltedWhy);
      }
      if (got.state === 'Success') {
        // BOOKED BY THE NOTES, NEVER BY THE BALANCE (kanban #1936, state audit 2026-11-12): the tool's "msat" is the client's balance after
        // its run less before - a reissue left by an earlier, killed run finishes in this run and counts in (paid twice: here and at that
        // exchange's retry), and a balance that has not risen yet counts 0 (TAKEN with nothing, refused for good). What the notes carried is
        // `carriedMsat` (the tool's e.amount()); a tool that does not say it holds the row in RECEIVING - asked again, its AlreadyReceived says it
        if (got.carriedMsat === undefined || got.carriedMsat === null) {
          note(id, EXCHANGE.RECEIVING, 'reissued; this seat\'s tool does not say what the notes carried: ask again');
          return refuse(503, 'that e-cash is taken here and its amount is read back on the next ask: ask again with the same e-cash');
        }
        carried = BigInt(got.carriedMsat);
      }
      else if (got.state === 'AlreadyReceived' && !askedBefore) {
        // RECEIVED BEFORE, BUT NOT BY THIS EXCHANGE (kanban #1204 RES-3): another spelling of the same notes, or notes this seat took elsewhere
        transition(id, EXCHANGE.RECEIVING, EXCHANGE.REFUSED, { why: 'those notes were received here before, not by this exchange' });
        log(`[exchange] ${id.slice(0, 12)}: AlreadyReceived on its first ask - refused, nothing paid`);
        return refuse(409, `federation ${from.slice(0, 8)} has those notes here already, from another exchange: nothing paid`);
      } else if (got.state === 'AlreadyReceived') {
        // OUR OWN EARLIER RECEIVE: the row was written before it, so this string was reissued for this exchange - its amount as the tool
        // reads it back (a tool from before #1160 cannot: the exchange is held, nothing paid)
        if (got.earlier && got.earlier !== 'Success') { note(id, EXCHANGE.RECEIVING, `the earlier receive is ${got.earlier}`); return refuse(503, `the earlier reissue of that e-cash is ${got.earlier}; ask again`); }
        if (got.carriedMsat === undefined || got.carriedMsat === null) {
          note(id, EXCHANGE.RECEIVING, 'received here before; this seat\'s tool does not say how much: held for the operator');
          log(`[exchange] ${id.slice(0, 12)}: received before, amount unknown to this tool - held, nothing paid`);
          return refuse(503, 'that e-cash is taken here and its amount cannot be read back yet: held, nothing paid twice');
        }
        carried = BigInt(got.carriedMsat);
      } else if (got.state === 'Invalid') {
        // NOT NOTES OF THIS FEDERATION (kanban #2384, #2436): the tool could not read them as e-cash, or they are another federation's, or of
        // a denomination it does not take - answered before anything reached a guardian, so nothing was taken: closed for good, never owed
        transition(id, EXCHANGE.RECEIVING, EXCHANGE.REFUSED, { why: `not e-cash of this federation: ${String(got.why || 'invalid').slice(0, 200)}` });
        return refuse(400, `that is not e-cash of federation ${from.slice(0, 8)}: ${String(got.why || 'invalid').slice(0, 120)}`);
      } else {
        transition(id, EXCHANGE.RECEIVING, EXCHANGE.REFUSED, { why: `the federation said ${got.state}` });
        return refuse(409, `federation ${from.slice(0, 8)} did not reissue that e-cash: ${got.state} (spent before?)`);
      }
      const t = transition(id, EXCHANGE.RECEIVING, EXCHANGE.TAKEN, { in_msat: String(carried), why: null });
      if (!t.ok) return t;
      r = get.get(id);
    }
    // THE SEAT'S NOTES OUT: what was taken, never more than was asked - named before they leave
    if (r.state === EXCHANGE.TAKEN) {
      let taken = BigInt(r.in_msat || 0);
      if (taken <= 0n) {
        // A ROW TAKEN WITH 0 (kanban #1936): booked by a balance that had not risen yet (before the fix above). Not refused for good: the
        // tool is asked again, and its AlreadyReceived of this row's own earlier Success says what the notes carried; booked once, guarded
        let got = null;
        try { got = await pin.ecashReceive(ecash); } catch (e) { return refuse(503, `federation ${from.slice(0, 8)} did not answer (${String(e.message).slice(0, 120)}); ask again with the same e-cash`); }
        if (!got || got.state !== 'AlreadyReceived' || got.earlier !== 'Success' || got.carriedMsat === undefined || got.carriedMsat === null || BigInt(got.carriedMsat) <= 0n)
          return refuse(503, 'that e-cash is taken here and what it carried cannot be read back yet: held, ask again');
        taken = BigInt(got.carriedMsat);
        durably(db, () => db.prepare("UPDATE ecash_exchanges SET in_msat = ? WHERE id = ? AND state = 'taken' AND (in_msat IS NULL OR in_msat = '0')").run(String(taken), id));
        r = get.get(id);
        if (r.state !== EXCHANGE.TAKEN || BigInt(r.in_msat || 0) !== taken) return refuse(409, 'that exchange moved on here while it was read back: ask again');
      }
      const asked = BigInt(r.want_msat || want);
      const pay = taken < asked ? taken : asked;
      const t = transition(id, EXCHANGE.TAKEN, EXCHANGE.SENDING, { pay_msat: String(pay), pay_ms: now() });   // kanban #1637: the hour it counts in
      if (!t.ok) return t;
      return send(id, pout, pay, { fresh: true });
    }
    if (r.state === EXCHANGE.SENDING) return send(id, pout, BigInt(r.pay_msat), { fresh: false });
    return refuse(409, `that exchange is ${r.state} here`);
  }

  // THE PAYOUT, keyed by the exchange id: a retry reads the keyed send back instead of spending again (kanban #1160)
  async function send(id, pout, pay, { fresh }) {
    let out = null;
    if (!fresh) {
      if (typeof pout.ecashSent !== 'function') {
        note(id, EXCHANGE.SENDING, 'the payout may have left; this seat\'s tool cannot read it back: held for the operator');
        return refuse(503, 'the payout\'s outcome is not known here and this seat\'s tool cannot read it back: held, nothing paid twice');
      }
      let seen;
      try { seen = await pout.ecashSent(id); }
      catch (e) { note(id, EXCHANGE.SENDING, `the keyed send could not be read back: ${e.message}`); return refuse(503, `the payout's outcome cannot be read yet (${String(e.message).slice(0, 120)}); ask again with the same e-cash`); }
      if (seen && seen.found) out = { ecash: seen.ecash, msat: BigInt(seen.msat) };
    }
    if (!out) {
      try { out = await pout.ecashSend(pay, { key: id }); }
      catch (e) {
        note(id, EXCHANGE.SENDING, `paying out failed: ${String(e.message).slice(0, 160)}`);
        log(`[exchange] ${id.slice(0, 12)}: the payout of ${pay} msat failed: ${e.message} - asked again, it is read back or paid once`);
        return refuse(503, `the payout failed (${String(e.message).slice(0, 120)}); ask again with the same e-cash`);
      }
    }
    const t = transition(id, EXCHANGE.SENDING, EXCHANGE.PAID, { out_msat: String(out.msat), out_ecash: out.ecash, why: null });
    if (!t.ok) return t;
    const r = get.get(id);
    log(`[exchange] ${id.slice(0, 12)}: ${r.in_msat} msat in ${r.from_fed.slice(0, 8)} -> ${out.msat} msat out in ${r.to_fed.slice(0, 8)}`);
    return { ok: true, msat: String(out.msat), ecash: out.ecash, federation: r.to_fed };
  }

  /** What this seat can exchange: the federations it holds notes in, and how much, msat (kanban #614). */
  // A STRANGER'S GET /exchange IS ONE BALANCE RUN AT MOST (kanban #4607, audit 2.0 c0-outsider-custody-3): offer() ran the seat's tool
  // `--mode balance` on the SHARED WRITE directory once per id asked, ids not de-duplicated, off every queue - 25 parallel asks naming
  // the home federation 8 times were 200 runs, 25 at once, each holding the client database the seat's settles and sends wait on. Now the
  // ids are de-duplicated (and at most 8), and each federation's balance is ONE run shared by every ask that comes while it runs, its
  // answer kept `offerFreshMs`; asks in that time read the kept answer. Runs for different federations go one after the other.
  const offerFreshMs = 5_000;
  const offerKept = new Map();   // federation -> { at, msat } | { running: Promise }
  let offerChain = Promise.resolve();
  function offerBalance(f, p) {
    const k = offerKept.get(f);
    if (k && k.running) return k.running;
    if (k && now() - k.at < offerFreshMs) return Promise.resolve(k.msat);
    const running = offerChain.then(() => p.ecashBalance()).then(
      (v) => { offerKept.set(f, { at: now(), msat: String(v) }); return String(v); },
      (e) => { offerKept.delete(f); throw e; });
    offerChain = running.catch(() => {});
    offerKept.set(f, { running });
    return running;
  }
  async function offer(feds) {
    const out = {};
    const ids = [...new Set((Array.isArray(feds) ? feds : []).map((f) => String(f).toLowerCase()).filter((f) => hex64.test(f) && trusts(f)))].slice(0, 8);   // kanban #6747: an ask joins no other federation
    for (const f of ids) {
      try { const p = await portOf(f); if (p && typeof p.ecashBalance === 'function') out[f] = await offerBalance(f, p); }
      catch { /* not answered */ }
    }
    // kanban #4698: what is left of the hour, so a page skips a seat whose hour is spent
    const left = perHourMsat - hourSpent();
    return { maxMsat: String(maxMsat), perHourMsat: String(perHourMsat), hourLeftMsat: String(left > 0n ? left : 0n), holds: out };
  }

  return { exchange, offer, stateOf: (id) => get.get(String(id)) || null };
}
