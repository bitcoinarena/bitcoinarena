// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE BACKUP RULE AT EVERY DOOR, AT THE SAME MOMENT (kanban #6914, preview 2026-12-23 03:18Z: a stake was locked in a backup grid's round, and the entry was refused). A backup is played until its
// window's primary has its certificate (kanban #702, #1119). The entry door judges afresh; GET /rounds keeps its word up to 30 s; a page asks POST /refused-lock with an empty body before it
// locks. This runs server.js' own lines - the rule, its kept answer, both doors, the handout and the certificate's hook - over one window of a primary and a backup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { playedOfWindow } from '../../arena-protocol/src/duty.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const SRC = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const cut = (a, b) => { const i = SRC.indexOf(a); assert.ok(i > 0, `server.js has no "${a.trim().slice(0, 70)}"`); const j = SRC.indexOf(b, i); assert.ok(j > i, b); return SRC.slice(i, j); };
const line = (a) => cut(a, '\n') + '\n';
const PRIMARY = 'aa'.repeat(32), BACKUP = 'bb'.repeat(32), T0 = 1800000000000;

/** One seat with both rounds of the window; the clock and the primary's certificate are the test's. */
function seat({ stake = 100000n } = {}) {
  const s = { now: T0, certified: false, backupCertified: true, entries: { [PRIMARY]: 0, [BACKUP]: 0 }, refusal: null, writes: 0 };
  const contractOf = (id) => ({ id, gameId: new Uint8Array(32).fill(1), federationId: new Uint8Array(32).fill(2), startTimeMs: BigInt(T0 + 60000), entryCloseMs: BigInt(T0 + 105000), committeeTimeMs: BigInt(T0 - 3600000), stakeMsat: stake });
  const round = { now: () => s.now, get: (rid) => ([PRIMARY, BACKUP].includes(toHex(rid)) ? { contract: Buffer.from(toHex(rid)) } : null), contractOf: (r) => contractOf(toHex(r)), entriesOf: (r) => Array(s.entries[toHex(r)]),
    stakeLockHolding: () => { s.writes += 1; } };
  const committeeOf = (r) => { const on = toHex(r) === PRIMARY ? s.certified : s.backupCertified; return { drawn: true, seated: { game: on, settlement: on } }; };
  const body = `
    const process = { env: {} };
    ${line('  const windowRounds = new Map();')}${line('  const windowKeyOf = (c) =>')}${cut('  const noteWindow = (rid, c) => {', '  // WHETHER THIS SEAT STILL HOLDS')}
    ${cut('  const unseatedAtOpen = (k, cc) => {', '  // A DRAW NOT YET SEATED, KEPT WHILE')}
    ${cut('  const offerRefusalOfRound = (rid,', '  // AN ORDER\'S LOCK THAT CAME AFTER')}
    ${cut('  const unenteredReturnOfRound = (rid,', '  // ROUNDS POSTED AHEAD OF THEIR BEACON')}
    const tablesSeated = new Set(), committeeDrawn = new Map(), listingKept = new Map(), makeClaimKey = () => {}, seatTable = () => {};
    const hooks = { ${cut('    onSeated: (rid, role, seated, contract = null,', '    } }) : null;')} } };
    const text = (res, status, why) => ({ status, why });
    const refusedLock = async (req, url, res = null) => { ${cut("      if (req.method === 'POST' && url.pathname === '/refused-lock') {", "        // A STRANGER'S UNCLAIMED COPY IN ANOTHER ROUND")} round.stakeLockHolding(); return text(res, 201, 'went on'); } };
    const entry = (contract, res = null) => { ${line('        { const why = offerRefusalOfRound(contract.roundId); if (why) return text(res, 409, `entry refused:')} return text(res, 201, 'taken'); };
    const handout = async (rid, { accepted = false, lockMade = null } = {}) => { const handout = { roundId: rid }, roundContract = round.contractOf(rid), lockShown = async () => null; ${cut(SRC.includes('    const played = accepted ? null : playedHere(') ? '    const played = accepted ? null : playedHere(' : '    { const why = accepted ? null : (offerRefusal(', '    // NO HANDOUT FOR A HEAD-TO-HEAD ROUND WHOSE')} return { ok: true }; };
    return { refusedLock, entry, handout, listed: (rid) => playedListed(rid, round.contractOf(rid)).played, onSeated: hooks.onSeated };`;
  const names = { round, committeeOf, isBackupRound: (r) => toHex(r) === BACKUP, marketWindowFor: () => null, seriesRefusedHere: () => false, playedOfWindow, toHex, fromHex, Date: { now: () => s.now }, decodeRoundContract: (b) => contractOf(Buffer.from(b).toString()),
    offerRefusal: () => s.refusal, deadGridRefusal: () => null, unenteredGraceMs: 60000, stakeLocks: {}, takesAnyFederation: () => false, read: async (req) => req.body, refusedBody: () => {}, lockFieldsFromJson: (x) => x, tableAnchorOf: () => null, seatTableOf: null };
  const S = new Function(...Object.keys(names), body)(...Object.values(names));
  round.seatDrawFree = () => false;
  const at = (id) => fromHex(id);
  /** What each door says of round `id` at this moment: true, it would take a stake or an entry. */
  s.doors = async (id) => { const r = await S.refusedLock({ method: 'POST', body: Buffer.alloc(0) }, new URL(`http://x/refused-lock?round=${id}`)), e = S.entry({ roundId: at(id) });
    assert.ok(r.status === 409 ? /offers that round/.test(r.why) : r.status === 400 && /^that is not a lock/.test(r.why), `${r.status} ${r.why}`); return { lock: r.status === 409, entry: e.status === 201, why: e.why }; };
  s.unknown = () => S.refusedLock({ method: 'POST', body: Buffer.alloc(0) }, new URL(`http://x/refused-lock?round=${'cc'.repeat(32)}`));
  s.list = (id) => S.listed(at(id)); s.handout = (id, o) => S.handout(at(id), o);
  s.certify = () => { s.certified = true; for (const role of ['game', 'settlement']) S.onSeated(at(PRIMARY), role, []); };
  s.list(PRIMARY); s.list(BACKUP); return s;   // both rounds are known to the window, as a seat that listed them once
}

test('the empty POST /refused-lock and POST /entry never disagree, before and after the primary\'s certificate, also while GET /rounds may keep its word', async () => {
  const s = seat();
  assert.deepEqual([(await s.doors(BACKUP)).entry, (await s.doors(PRIMARY)).entry, s.list(BACKUP)], [true, true, true], 'the primary has no certificate and its entry is open: the backup is played');
  s.now += 5000; s.certify();
  for (let ms = 0; ms <= 40000; ms += 1000) { const b = await s.doors(BACKUP), p = await s.doors(PRIMARY); assert.equal(b.lock, b.entry, `backup, ${ms} ms after`); assert.equal(p.lock, p.entry); assert.equal(b.entry, false); assert.match(b.why, /played on its primary grid/); assert.equal(p.entry, true); s.now += 1000; }
  assert.equal(s.writes, 0, 'the empty body went past the door'); assert.equal((await s.unknown()).status, 404);
});
test('the two doors agree on every other state of the window, and on a refusal for another reason', async () => {
  for (const certified of [false, true]) for (const backupCertified of [false, true]) for (const pe of [0, 1]) for (const be of [0, 1]) for (const refusal of [null, 'that federation is draining: no new round or deposit names it']) {
    const s = seat(); Object.assign(s, { certified, backupCertified, refusal, entries: { [PRIMARY]: pe, [BACKUP]: be } }); s.now += 31000;
    for (const id of [PRIMARY, BACKUP]) { const d = await s.doors(id); assert.equal(d.lock, d.entry, JSON.stringify({ certified, backupCertified, pe, be, refusal, id: id.slice(0, 2) })); }
  }
});
test('GET /rounds drops its kept word when a certificate of the window arrives, not 30 s later', () => {
  const s = seat(); assert.equal(s.list(BACKUP), true); s.now += 5000; s.certify(); assert.equal(s.list(BACKUP), false, 'the list still says the backup is played'); assert.equal(s.list(PRIMARY), true);
});
test('a handout is not taken for a round this seat does not play; one whose stake is locked already is, and so is a peer\'s', async () => {
  const s = seat(); assert.equal((await s.handout(BACKUP)).ok, true); s.certify();
  const no = await s.handout(BACKUP); assert.equal(no.ok, false, 'the handout was taken'); assert.match(no.why, /^handout refused: this window is played on its primary grid/); assert.equal(no.status, 409);
  assert.equal((await s.handout(PRIMARY)).ok, true); assert.equal((await s.handout(BACKUP, { lockMade: 'x' })).ok, true); assert.equal((await s.handout(BACKUP, { accepted: true })).ok, true);
  const free = seat({ stake: 0n }); free.certify(); assert.equal((await free.handout(BACKUP)).ok, true);
});
