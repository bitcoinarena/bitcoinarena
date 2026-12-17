// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #1489 q91 outsider-entry-3 (a gap in #3938 "only the fields it is"): POST /batch-certificate KEEPS A STRANGER'S RECORD WHOLE.
// #3938 made ask() keep a cancel or sell as its signed-over fields only, because a padded body stored and served again pushed a seat's answers past
// the BODY_MOST a peer reads. certify() - the public POST /batch-certificate, no auth beyond the certificate's signatures - still stores
// JSON.stringify(cert.record) as posted (#store, and the #3225 supersede). A certified batch's id is the hash of its items' ids only, so any field
// added to a real certified record (public at every seat's GET /book-certificates) keeps its id and its signatures. A seat that does not hold batch
// k certified yet (it missed the leader's POST /batch and certificate - kanban #740's measured case, two overloaded seats of seven; or it declined
// k) takes the stranger's padded copy, keeps it, and serves it in its GET /book-certificates pages: one page holds at least one certificate, so a
// record padded to the door's 8 MiB is a page past the BODY_MOST every peer reads (order-batch.js #syncOnce jsonUpTo). That seat's cursor never
// moves past k at any peer: it is unheard for the rest of the market, and with one more of the five seats slow or down no seat's read hears the
// threshold - the book is not settled ("not yet") until SYNC_GIVE_UP_MS.
// SAFE: a record taken from a certificate is kept as its fields, and a seat's certificate page stays readable by its peers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { BODY_MOST } from '../src/body-read.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-q91-3', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const player = (n) => ({ ...LOSER, name: `q${n}`, key: b32(0x90 + n), worldSecret: b32(0) });
const B = 500;

test('#1489 q91 outsider-entry-3: a stranger\'s copy of a certified batch padded with an extra field is not kept whole at a seat that missed the batch', { timeout: 110000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND,
    endMs: testNow() + 1800000, serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  const base = (d) => `http://127.0.0.1:${d.port}`;
  const rid = toHex(w.rid);
  const nextK = async () => { const k = Math.floor(testNow() / B); while (testNow() < (k + 1) * B + 20) await wait(5); return k; };
  const facts = {};
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    for (const d of w.nodes) d.orderBook.intervalMs = B;
    // BATCH A: one Up order, certified by five seats; the two others never receive its record or its certificate (kanban #740's measured case)
    await lockAndPlay(w, player(1), { noMarks: true, pick: YES, order: { price: 60000n } });
    const kA = await nextK();
    const leadA = w.nodes.find((d) => d.orderBook.leads(w.rid, kA));
    const lagging = w.nodes.filter((d) => d !== leadA).slice(-2);
    const healthy = w.nodes.filter((d) => !lagging.includes(d));
    // The two still answer the leader's proposal ask (kanban #5213): with them left out of peersFor, an order that reached the leader before
    // kA-1's cutoff waited for kA-1's leader whenever that leader was one of the two (lead()'s prevOpen, #4357 option D), and batch A came out empty
    const fetchA = leadA.orderBook.fetcher;
    const missed = (u) => lagging.some((d) => u.startsWith(`${base(d)}/batch?`) || u.startsWith(`${base(d)}/batch-certificate?`));
    leadA.orderBook.fetcher = async (u, o) => (missed(u) ? new Response('lagging', { status: 503 }) : fetchA(u, o));
    const a = await leadA.orderBook.lead(w.rid, kA);
    leadA.orderBook.fetcher = fetchA;
    assert.equal(a.ok, true, a.why);
    assert.deepEqual([a.certified, a.heldBy], [true, 5]);

    // THE STRANGER: reads the certificate at any healthy seat's public GET /book-certificates, adds one field of junk to its record so the POST is
    // exactly BODY_MOST bytes (the door's own limit), and posts it to the seats that lack batch A (they list nothing at their own GET /book-certificates)
    const pub = await (await fetch(`${base(healthy[0])}/book-certificates?round=${rid}&page=1`)).json();
    const cert = pub.certificates.find((c) => String(c.record.k) === String(kA));
    assert.ok(cert, 'the healthy seat serves batch A');
    const bare = JSON.stringify({ record: { ...cert.record, pad: '' }, sigs: cert.sigs });
    const padded = JSON.stringify({ record: { ...cert.record, pad: 'x'.repeat(BODY_MOST - Buffer.byteLength(bare)) }, sigs: cert.sigs });
    facts.postBytes = Buffer.byteLength(padded);
    const posted = [];
    for (const d of lagging) { const r = await fetch(`${base(d)}/batch-certificate?round=${rid}`, { method: 'POST', body: padded }); posted.push(`${r.status} ${(await r.text()).slice(0, 80)}`); }
    facts.posted = posted;

    // WHAT THE SEAT KEPT AND SERVES: a peer reads a page of GET /book-certificates up to BODY_MOST bytes (order-batch.js #syncOnce, jsonUpTo)
    const pages = [];
    for (const d of lagging) {
      const r = await fetch(`${base(d)}/book-certificates?round=${rid}&page=1`);
      const n = (await r.arrayBuffer()).byteLength;
      let kept = null; try { kept = JSON.parse(d.round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), kA).record); } catch { kept = null; }
      pages.push({ status: r.status, bytes: n, keptPadBytes: kept && typeof kept.pad === 'string' ? kept.pad.length : 0 });
    }
    facts.pages = pages;
    // and a healthy seat's read of the other seats (forced, every seat asked)
    const s = await healthy[0].orderBook.sync(w.rid, { force: true });
    await wait(300);
    facts.sync = { ok: s.ok, heard: s.heard, needed: s.needed, why: s.why || null };
    // one more seat of the five slow or down: the read hears 4 of 5 for good (its cursor never moves past batch A at the padded seats)
    const down = healthy[healthy.length - 1];
    const ob = healthy[0].orderBook, was = ob.fetcher;
    ob.fetcher = async (u, o) => (u.startsWith(`${base(down)}/`) ? new Response('down', { status: 503 }) : was(u, o));
    const s2 = await ob.sync(w.rid, { force: true });
    ob.fetcher = was;
    facts.syncOneDown = { ok: s2.ok, heard: s2.heard, needed: s2.needed, why: (s2.why || '').slice(0, 400) };
    console.log('  FACTS (q91 outsider-entry-3):', JSON.stringify(facts));
    for (const p of pages) {
      assert.equal(p.keptPadBytes, 0, `a seat that missed batch A kept the stranger's copy whole - ${p.keptPadBytes} bytes of junk in its stored record: ${JSON.stringify(facts)}`);
      assert.ok(p.bytes <= BODY_MOST, `a seat's GET /book-certificates page is ${p.bytes} bytes, past the ${BODY_MOST} a peer reads: ${JSON.stringify(facts)}`);
    }
  } finally { await w.close(); }
});
