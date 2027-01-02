// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4020 (follow-up of #3947): POST /item-purchase asked every other seat GET /served?finals=1 for the record's window before it
// checked the buyer's signature (protocol purchaseStands checks it last, in keepItemPurchase) - so anyone posting a purchase no buyer
// signed, or one under another key, made the seat fan out to every seat of the network, and each of those read and answered its FINALs.
// SAFE: the buyer's signature is checked at the door; an unsigned or forged purchase is refused before any seat is asked, an honest one
// is still checked against every seat's served list, kept and handed on.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { donationContractFields } from '../src/stake-lock-signer-node.js';
import { testDevKey } from './plugins/sign.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { NEXTBLOCK, TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { ITEMS_VERSION } from '../../arena-protocol/src/constants.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_KEYS_REGTEST as KEYS } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId, vestedShares } from '../../arena-protocol/src/donation.js';
import { encodePurchase, purchaseId, purchaseImage, purchaseOutputs } from '../../arena-protocol/src/purchase.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { toHex } from '../../arena-protocol/src/hash.js';

// kanban #7598: the end of the purchase layouts before 38 is a block height; the test gives it at the door
const end = { on: false };
const purchaseServedModule = await import('../src/purchase-served.js');
mock.module('../src/purchase-served.js', { namedExports: { ...purchaseServedModule, purchaseLayoutEnded: () => end.on } });
const { serve } = await import('../src/server.js');
const { opts } = await import('./window-fixture.js');   // it imports server.js too: after the mock

const b32 = (n) => new Uint8Array(32).fill(n);
const DEV = testDevKey('items dev 4020');
const { signature: _s, ...BODY } = NEXTBLOCK.manifest;
const MANIFEST = signManifest({ ...BODY, gameDevPubkey: DEV.pubkey, items: [{ id: 'large-truck', name: 'Larger truck', priceSat: 500n, unlock: b32(0xa1) }],
  requiredProtocolVersion: ITEMS_VERSION }, DEV);
const GAME = { ...NEXTBLOCK, manifest: MANIFEST, gameId: gameIdOf(MANIFEST) };
const CENSUS_HEIGHT = 900000;
const SECRETS = [b32(0x41), b32(0x42), b32(0x43)];
const SEATS = SECRETS.map((s) => schnorr.getPublicKey(s));
const BUYER = b32(0x77);
const contract = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 3, settlementSlots: 3, gameId: GAME.gameId, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(KEYS.recipients), censusHeight: CENSUS_HEIGHT, censusRoot: b32(2),
  committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, protocolVersion: ITEMS_VERSION, nodes: SEATS,
};
// the federation: it holds exactly the outputs it is handed
const cid = (f) => createHash('sha256').update(JSON.stringify(f, (k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? toHex(v) : v))).digest('hex');
const fedHolding = (held) => ({ status: async (o) => { const c = held.get(`${toHex(o.txid)}:${o.outIdx}`); return c ? { stored: { contractId: c } } : null; }, contractId: async (f) => cid(f) });

// ANOTHER SEAT OF THE NETWORK: answers GET /served with nothing it holds, takes a handed-on purchase, and counts every request made to its own address.
// The address has a path of its own (kanban #3919): a test file running beside this one still asked a closed seat of its own whose port this one got, and
// its requests were counted here (GET /order-locks, POST /fee-lock, POST /lock)
const HERE = '/seat-4020';
async function otherSeat() {
  const seen = [];
  const srv = createServer((req, res) => {
    if (!req.url.startsWith(`${HERE}/`)) { req.resume(); res.writeHead(404); return res.end(); }
    const path = req.url.slice(HERE.length);
    seen.push(`${req.method} ${new URL(path, 'http://x').pathname}`);
    req.resume();
    req.on('end', () => {
      if (req.method === 'GET' && path.startsWith('/served')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ held: [] })); }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"kept":"new"}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}${HERE}`, seen, close: () => new Promise((r) => srv.close(r)) };
}

test('an unsigned or forged item purchase is refused at the door and asks no other seat; an honest one is still checked, kept and handed on', async () => {
  const now = Date.now();
  const to = now - 60000, from = to - 86400000;
  const store = openStore(':memory:');
  // the newest round names the network (its donation authority), and the seat holds three seats' FINALs on one round of the window
  const r = new Round(store, () => now, { plugins: [GAME] });
  r.open(contract);
  const rid = b32(0x5a), at = now - 3600000;
  const sn = store.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)');
  const ins = store.prepare('INSERT INTO final_sigs (round_id, entry_id, run_id, signer_pubkey, bytes, seen_ms) VALUES (?, ?, ?, ?, ?, ?)');
  for (const k of SEATS) sn.run(rid, k);
  for (const s of SECRETS) {
    const bytes = signFinalSig({ roundId: rid, entryId: b32(1), runId: b32(0x77), signerPubkey: schnorr.getPublicKey(s), signedAtMs: BigInt(at) }, (d) => schnorr.sign(d, s));
    ins.run(rid, bytes.subarray(35, 67), b32(0x77), bytes.subarray(99, 131), bytes, at);
  }
  const peer = await otherSeat();
  const held = new Map();
  const d = await serve(store, { port: 0, ...opts, plugins: [GAME], donationSets: [KEYS], stakeLocks: fedHolding(held), peers: [peer.url] });
  try {
    const at0 = `http://127.0.0.1:${d.port}`;
    const served = await (await fetch(`${at0}/served?to=${to}&from=${from}`)).json();
    assert.equal(served.nodes.length, 3, 'the seat holds three served nodes in the window');
    const p = { gameDevPubkey: DEV.pubkey, gameName: MANIFEST.gameName, itemId: 'large-truck', priceSat: 500n, playerPubkey: schnorr.getPublicKey(BUYER), federationId: TEST_FEDERATION_ID,
      txid: b32(0x7a), servedFromMs: BigInt(from), servedToMs: BigInt(to), servedRoot: Uint8Array.from(Buffer.from(served.root, 'hex')), boughtAtMs: BigInt(now - 1000),
      outputs: purchaseOutputs({ priceSat: 500n, servedKeys: served.nodes.map((n) => n.key), networkSet: vestedShares(KEYS.recipients, CENSUS_HEIGHT), gameSet: GAME.donationSet })
        .outputs.map((o, i) => ({ outIdx: i, pk: o.pk, msat: o.msat })) };
    for (const o of p.outputs) held.set(`${toHex(p.txid)}:${o.outIdx}`, cid(donationContractFields({ recipientPk: o.pk, amountMsat: o.msat, image: purchaseImage(p) })));
    const post = async (signature) => {
      const res = await fetch(`${at0}/item-purchase`, { method: 'POST', body: JSON.stringify({ purchase: toHex(encodePurchase(p)), signature }) });
      return [res.status, (await res.text()).trim()];
    };
    // FORGED: signed by another key than the buyer's named in it; UNSIGNED: no signature at all; and a signature of 64 bytes of noise
    for (const [what, sig] of [['forged', toHex(schnorr.sign(purchaseId(p), b32(0x55)))], ['unsigned', ''], ['noise', '11'.repeat(64)]]) {
      peer.seen.length = 0;
      const [st, why] = await post(sig);
      assert.equal(st, 422, `the ${what} purchase is refused (${why})`);
      assert.match(why, /signature/, `the ${what} purchase is refused for its signature`);
      await new Promise((ok) => setTimeout(ok, 100));
      assert.deepEqual(peer.seen, [], `the ${what} purchase made the seat ask the other seat ${peer.seen.join(', ')}`);
    }
    // HONEST: checked against every seat's served list (the fan-out), kept, and handed on
    peer.seen.length = 0;
    const [st, body] = await post(toHex(schnorr.sign(purchaseId(p), BUYER)));
    assert.equal(st, 200, body);
    assert.equal(JSON.parse(body).kept, 'new');
    assert.ok(peer.seen.includes('GET /served'), 'the honest purchase asks the other seat for its served list');
    for (let i = 0; i < 50 && !peer.seen.includes('POST /item-purchase'); i++) await new Promise((ok) => setTimeout(ok, 20));
    assert.ok(peer.seen.includes('POST /item-purchase'), 'the honest purchase is handed on to the other seat');
    const items = await (await fetch(`${at0}/items?player=${toHex(p.playerPubkey)}`)).json();
    assert.deepEqual(items.items.map((x) => x.itemId), ['large-truck'], 'the buyer owns the item');
    // KEPT HERE (kanban #7598): handed again it is answered before any other seat is asked - also once its layout has ended
    for (const ended of [false, true]) {
      end.on = ended; peer.seen.length = 0;
      const [s2, b2] = await post(toHex(schnorr.sign(purchaseId(p), BUYER)));
      assert.equal(s2, 200, `the kept purchase, layout ended ${ended} (${b2})`);
      assert.deepEqual(JSON.parse(b2), { id: toHex(purchaseId(p)), kept: 'held' });
      await new Promise((ok) => setTimeout(ok, 100));
      assert.deepEqual(peer.seen, [], `the kept purchase made the seat ask the other seat ${peer.seen.join(', ')}`);
    }
    // A NEW ONE OF AN ENDED LAYOUT is refused before any seat is asked
    const q = { ...p, txid: b32(0x7b) };
    peer.seen.length = 0;
    const res = await fetch(`${at0}/item-purchase`, { method: 'POST', body: JSON.stringify({ purchase: toHex(encodePurchase(q)), signature: toHex(schnorr.sign(purchaseId(q), BUYER)) }) });
    const why = await res.text();
    assert.equal(res.status, 422, why);
    assert.match(why, /purchase layout/);
    await new Promise((ok) => setTimeout(ok, 100));
    assert.deepEqual(peer.seen, [], `the purchase of an ended layout made the seat ask the other seat ${peer.seen.join(', ')}`);
  } finally { await d.close(); await peer.close(); }
});
