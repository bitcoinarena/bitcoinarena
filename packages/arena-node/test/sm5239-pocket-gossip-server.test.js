// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SPEC RULING #5239 B and R2 at a running seat: a ticket it signed is told to the census seats (POST /pocket-ticket-heard), again each pass
// until a seat answered; the door takes a told ticket only from a census key; the hoster probe pass runs beside it without an error.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pocketTicketId, pocketTicketFromJson } from '../../arena-protocol/src/pocket.js';
import { joinedWithLock } from './lock-fixture.js';

const key = (n) => { const sk = new Uint8Array(32).fill(n); return { sk, pk: schnorr.getPublicKey(sk) }; };

test('#5239 a seat tells the census seats each ticket it signed, until one answers; its door refuses a told ticket from a key outside the census', async () => {
  process.env.ARENA_POCKET_GOSSIP_MS = '100';
  process.env.ARENA_POCKET_PROBE_MS = '100';
  const heard = [];
  let answer = 503;
  const peer = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => { heard.push({ path: req.url, body: JSON.parse(b || '{}') }); res.writeHead(answer, { 'content-type': 'application/json' }); res.end('{}'); });
  });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  const errors = []; const was = console.error; console.error = (...a) => { errors.push(a.join(' ')); was(...a); };
  const s = await joinedWithLock({ servedFileGiven: { peers: () => [{ base: `http://127.0.0.1:${peer.address().port}`, node: 'ab'.repeat(32) }] } });
  try {
    const r = s.d.round, now = r.now(), hoster = key(90), player = key(91), claim = key(92);
    // a ticket of the seat's own round: the gossip carries that round's contract (kanban #5247), and the ticket signs its issue time
    const t = { hoster: hoster.pk, round: s.rid, player: player.pk, claimKey: claim.pk, amountMsat: 120000n, expiryMs: BigInt(now + 600000), issuedMs: BigInt(now) };
    r.takePocketTicket({ hoster: t.hoster, roundId: t.round, player: t.player, claimKey: t.claimKey, id: pocketTicketId(t), amountMsat: t.amountMsat, expiryMs: t.expiryMs, issuedMs: t.issuedMs }, () => ({ ok: true }));
    const until = Date.now() + 5000;
    while (heard.length < 2 && Date.now() < until) await new Promise((x) => setTimeout(x, 50));
    assert.ok(heard.length >= 2, `told ${heard.length} time(s): a seat that has not answered is told again next pass`);
    const m = heard[0];
    assert.equal(m.path, '/pocket-ticket-heard');
    assert.equal(m.body.contract, toHex(new Uint8Array(r.get(s.rid).contract)), 'the round\'s contract travels with the ticket');
    assert.equal(m.body.seat, toHex(r.pubkey));
    const got = pocketTicketFromJson(m.body.ticket);
    assert.equal(toHex(pocketTicketId(got)), toHex(pocketTicketId(t)));
    assert.equal(schnorr.verify(fromHex(m.body.sig), pocketTicketId(t), r.pubkey), true, 'signed by the seat over the ticket id');
    answer = 200;
    while (Date.now() < until && heard.length < 3) await new Promise((x) => setTimeout(x, 50));
    const n = heard.length;
    await new Promise((x) => setTimeout(x, 400));
    assert.equal(heard.length, n, 'a seat that answered is not told again');
    // the door: not JSON, a malformed message, a key outside the census
    const base = `http://127.0.0.1:${s.d.port}`;
    assert.equal((await fetch(`${base}/pocket-ticket-heard`, { method: 'POST', body: 'nope' })).status, 400);
    assert.equal((await fetch(`${base}/pocket-ticket-heard`, { method: 'POST', body: JSON.stringify({ ticket: { x: 1 } }) })).status, 400);
    const stranger = key(93);
    const told = await fetch(`${base}/pocket-ticket-heard`, { method: 'POST', body: JSON.stringify({ ...m.body, seat: toHex(stranger.pk), sig: toHex(schnorr.sign(pocketTicketId(t), stranger.sk)) }) });
    assert.equal(told.status, 409);
    assert.match((await told.json()).why, /not in the census/);
    assert.deepEqual(errors.filter((e) => /\[pocket\]/.test(e)), [], 'the gossip and the hoster probe passes run without an error');
  } finally {
    console.error = was;
    delete process.env.ARENA_POCKET_GOSSIP_MS; delete process.env.ARENA_POCKET_PROBE_MS;
    await s.d.close(); await new Promise((r) => peer.close(r));
  }
});
