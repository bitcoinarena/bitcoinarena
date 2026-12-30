// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 refute 3 of #1532 (after #1917): the slash share is bounded per accused node PER ROUND only. One committee member
// sits on many rounds this seat holds (live: a seat is on about half of all rounds, thousands of them, most with no entry), so it
// signs throwaway results about random players and files a proof against ITSELF in RELAY_SLASH_RESERVE / RELAY_SLASH_ACCUSED_MOST
// (16) rounds: the whole slash share is full. A real slash proof against ANOTHER committee member (its accomplice) in another
// round then gets 507 - the relay that exists to carry slash proofs carries none until those rounds' claim windows pass.
// Safe behaviour: what one accused node can park over all rounds is bounded below the share, so an honest proof is still kept.
// One accused node is now held to RELAY_SLASH_NODE_MOST over all rounds: its own signatures fill only that, and another node's proof is taken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.ARENA_RELAY_MOST = String(1024 * 1024);                    // slash share 128 KiB
process.env.ARENA_RELAY_SLASH_ACCUSED_MOST = String(16 * 1024);       // per accused per round: one whole proof fits
process.env.ARENA_RELAY_SLASH_NODE_MOST = String(32 * 1024);          // per accused over all rounds: one whole proof fits, a quarter of the share
const { serve } = await import('../src/server.js');
const { relayRowCost } = await import('../src/store.js');
// 2.0 (kanban #1489 port of #2055): PUT /slash takes a complete fraud proof (5A.3B), its id H(fraud_proof); a held round is one whose contract reads
const { encodeSlashProof, joinSlashEvidence, encodeFraudProof, fraudProofHash } = await import('../../arena-protocol/src/slash.js');
const { encodePlayerResult, joinSignedResult, resultId } = await import('../../arena-protocol/src/result.js');
const { toHex } = await import('../../arena-protocol/src/hash.js');
const { encodeEntryContract } = await import('../../arena-protocol/src/contracts.js');
const { schnorr } = await import('@noble/curves/secp256k1.js');
const { HOSTED } = await import('./plugins/hosted.js');
const { BOND, accuse, b32, playedRound } = await import('./forfeit-round.js');

const r = (n) => new Uint8Array(randomBytes(n));
const signer = () => { const sk = schnorr.utils.randomSecretKey ? schnorr.utils.randomSecretKey() : schnorr.utils.randomPrivateKey(); return { sk, pk: schnorr.getPublicKey(sk) }; };
// the throwaway evidence is about a player of that round, with a bundle nobody reads beside it (8 KiB a proof)
function proofOf(rid, player, who) {
  const res = { roundId: rid, playerPubkey: player, outcome: 'DELIVERED', score: 1, transcriptHash: r(32), simCoreHash: r(32), nodePubkey: who.pk };
  const proof = { roundId: rid, playerPubkey: res.playerPubkey, nodePubkey: who.pk, transcriptHash: res.transcriptHash, signedResultId: resultId(res), bondTxid: BOND.txid, bondVout: BOND.vout };
  const bytes = encodeFraudProof({ evidence: joinSlashEvidence(encodeSlashProof(proof), joinSignedResult(encodePlayerResult(res), schnorr.sign(resultId(res), who.sk))), bundle: new Uint8Array(8 * 1024).fill(7) });
  return { id: toHex(fraudProofHash(bytes)), bytes };
}

test('one committee member fills the whole slash share over many rounds; an honest proof against another node is then refused', async () => {
  const w = playedRound(), db = w.stores[0], cheat = w.seats[1], attacker = signer();
  const whole = accuse(w, cheat, w.player);
  const rounds = Array.from({ length: 39 }, (_, i) => w.seats[0].open({ ...w.contract, censusRoot: b32(0x10 + i) }));
  const player = w.player.entry.playerPubkey;
  for (const rid of rounds) {
    db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(rid, attacker.pk);
    db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(r(32), rid, encodeEntryContract({ ...w.player.entry, roundId: rid }));
  }
  const advert = (nodePubkey) => [toHex(nodePubkey), { nodePubkey, bondTxid: BOND.txid, bondVout: BOND.vout }];
  const seat = await serve(db, { port: 0, plugins: HOSTED, advertsFor: () => new Map([advert(cheat.pubkey), advert(attacker.pk)]) });
  const at = (p) => `http://127.0.0.1:${seat.port}/slash/${p.id}`;
  const put = async (p) => { const x = await fetch(at(p), { method: 'PUT', body: p.bytes }); await x.text(); return x.status; };
  try {
    let kept = 0;
    const refused = [];
    for (const rid of rounds) {   // a proof against itself in every round (the relay keeps one per round, accused and player)
      const s = await put(proofOf(rid, player, attacker));
      if (s === 201) kept++; else refused.push(s);
    }
    const held = db.prepare('SELECT bytes FROM relayed WHERE accused = ?').all(Buffer.from(attacker.pk)).reduce((n, x) => n + relayRowCost(x.bytes.length), 0);
    console.log(`proofs against ONE node kept: ${kept} (${held} bytes), refused ${refused.length} times with ${[...new Set(refused)].join(' ')}; honest proof ${whole.length} bytes`);
    assert.ok(kept > 1, 'a committee member\'s own signed proofs are taken, up to its share');
    assert.ok(refused.length > 0 && kept + refused.length === rounds.length, 'its share was reached');
    assert.ok(held <= 32 * 1024, `one node holds ${held} bytes over all rounds`);
    const honest = { id: toHex(fraudProofHash(whole)), bytes: whole };
    const got = await put(honest);
    console.log(`honest proof against another node: ${got}`);
    assert.equal(got, 201, `an honest slash proof was refused with ${got} after one node's own proofs`);
    const back = await fetch(at(honest));
    assert.equal(toHex(new Uint8Array(await back.arrayBuffer())), toHex(whole));
  } finally { await seat.close(); }
});
