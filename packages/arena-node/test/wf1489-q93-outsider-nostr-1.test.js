// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93 outsider-nostr-1: A STRANGER'S UNSIGNED-BY-THE-SERVER "RECEIPTS" BURY A PLAYER'S REAL ZAPS.
// arena-client zap.js zapsReceived(recipient, { nostrPubkey }) asks each relay for {kinds:[9735], '#p':[recipient], limit:500} - no
// `authors` - and only afterwards (zapTotals -> zapReceiptStands) drops receipts not signed by the recipient's Lightning-address server.
// Any free key may publish kind 9735 to the game's own relay (RELAY_KINDS keeps it, no PoW below 90 % fill); events that tag #p R are a
// correct NIP-01 answer to that filter. A stranger with a throwaway key publishes 500 junk kind-9735 events tagging the player, dated
// newer than the real receipts (created_at up to now + 900 s is accepted): the relay answers the 500 newest - all junk - and the
// page counts 0 zaps for the player while the relay holds the server's genuine receipt.
// Safe behaviour: the player's genuine, server-signed receipt is still counted (e.g. the read asks authors:[nostrPubkey]).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { schnorr } from '@noble/curves/secp256k1.js';
import { zapRequestTemplate, zapReceiptTemplate } from '../../arena-protocol/src/zap.js';
import { signNostr } from '../src/zap-address.js';
import { startRelay } from '../src/nostr-relay.js';
import { testInvoice } from './bolt11-fixture.js';
import { zapsReceived } from '../../arena-client/src/zap.js';

const hex = (b) => Buffer.from(b).toString('hex');
const sha = (s) => new Uint8Array(createHash('sha256').update(s).digest());
const curve = { pointX: (s) => schnorr.getPublicKey(s), signSchnorr: (m, s) => schnorr.sign(m, s), verify: (sig, m, k) => schnorr.verify(sig, m, k) };
const keyPair = () => { const secret = schnorr.utils.randomSecretKey(); return { secret, pubkey: hex(schnorr.getPublicKey(secret)) }; };

const client = async (port) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((r) => ws.on('open', r));
  const oks = new Map();
  ws.on('message', (m) => { const a = JSON.parse(String(m)); if (a[0] === 'OK') oks.set(a[1], a); });
  const put = async (e) => {
    ws.send(JSON.stringify(['EVENT', e]));
    for (const t = Date.now(); Date.now() - t < 3000; await new Promise((r) => setTimeout(r, 2))) if (oks.has(e.id)) return oks.get(e.id);
    return null;
  };
  return { ws, put };
};

test('wf1489-q93-outsider-nostr-1: 500 stranger kind-9735 events tagging a player do not hide the player\'s real zap receipt', async () => {
  // the shared signature budget is raised only so the test does not have to pace itself over a few seconds; per socket the
  // relay's own 60-messages-per-10-s budget stands (the stranger uses ten sockets)
  const relay = await startRelay({ port: 0, limits: { verifyBurst: 100000, verifyPerS: 100000 } });
  const sockets = [];
  try {
    const payer = keyPair(), bob = keyPair(), server = keyPair(), stranger = keyPair();
    const nowS = Math.floor(Date.now() / 1000);
    // ONE REAL ZAP TO BOB, receipt signed by his Lightning-address server and kept on the game's relay
    const request = signNostr({ ...zapRequestTemplate({ recipient: bob.pubkey, amountMsat: 21000n, relays: ['wss://relay.example'], comment: 'gg' }), created_at: nowS - 120 },
      { secret: payer.secret, curve });
    const description = JSON.stringify(request);
    const preimage = randomBytes(32);
    const invoice = testInvoice({ amountMsat: 21000n, paymentHash: sha(preimage), descriptionHash: sha(description) });
    const receipt = signNostr(zapReceiptTemplate({ request, description, invoice, preimage: hex(preimage), paidAtS: nowS - 100 }), { secret: server.secret, curve });
    const honest = await client(relay.port); sockets.push(honest);
    const ok = await honest.put(receipt);
    assert.equal(ok && ok[2], true, `the server's receipt is kept (${ok && ok[3]})`);

    // control: before the flood the page counts the zap
    const url = `ws://127.0.0.1:${relay.port}`;
    const before = await zapsReceived(bob.pubkey, { relays: [url], nostrPubkey: server.pubkey, curve, WebSocketImpl: WebSocket, timeoutMs: 3000 });
    assert.equal(before.count, 1, 'control: the real receipt is counted before the flood');

    // THE STRANGER: one throwaway key, 500 kind-9735 events tagging bob, dated newer than the real receipt (inside the relay's +900 s)
    let kept = 0;
    for (let s = 0; s < 10; s++) {
      const c = await client(relay.port); sockets.push(c);
      for (let i = 0; i < 50; i++) {
        const junk = signNostr({ kind: 9735, tags: [['p', bob.pubkey], ['bolt11', 'x'], ['description', '{}']], content: `${s}-${i}`, created_at: nowS + 600 }, { secret: stranger.secret, curve });
        const r = await c.put(junk);
        if (r && r[2] === true) kept++;
      }
    }
    assert.equal(kept, 500, 'the relay keeps all 500 stranger events (they are well formed, kind 9735 is a kept kind)');

    const after = await zapsReceived(bob.pubkey, { relays: [url], nostrPubkey: server.pubkey, curve, WebSocketImpl: WebSocket, timeoutMs: 3000 });
    assert.equal(after.count, 1, `after a stranger's 500 junk kind-9735 events the page counts ${after.count} zap(s), ${after.msat} msat for the player, while the relay still holds the server-signed receipt (${relay.events().some((e) => e.id === receipt.id)})`);
    assert.equal(after.msat, 21000n);
  } finally {
    for (const c of sockets) c.ws.terminate();
    await relay.close();
  }
});
