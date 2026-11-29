// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE'S HANDOFF AGAINST REAL SEATS (kanban #3978, #3925 step 4, spec §25B.2, §25B.4): two seats of one protocol-40 round, each at an origin
// of its own (127.0.0.1:<p> and localhost:<q>). The page's rank and identity check pick the hoster that proves its key at its own address - a
// seat answering under another node's address proves nothing - the play address it builds is served by that seat with the round's client, and
// the result is read from the committee's signed records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { handoffHosters, handoffPickHoster, handoffProveAt, handoffMake, handoffPlayUrl, handoffDecode, handoffSignedResult } from '../../arena-client/src/handoff.js';
import { forgetProofs } from '../../arena-client/src/seat-identity.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const verify = (sig, m, k) => schnorr.verify(sig, m, k);

test('#3978 the page picks the hoster that proves its key at its own address, and that seat serves the play address it built', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-e2e-3978-'));
  const client = Buffer.from('<!doctype html><title>hosted 3978</title><script>document.title = location.hash.length > 20 ? "handed" : "none"</script>');
  writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const g = testHeadToHeadGame({ name: 'handoff-e2e-3978', core, clients: [fromHex(sha(client))], revealWindowMs: 3600000n });
  const reg = { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] };
  const slot = bondedChainSlot();
  const d = await serve(openStore(':memory:'), { plugins: [...HOSTED, reg], port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
  try {
    const other = new Uint8Array(32).fill(0x44), otherPk = schnorr.getPublicKey(other);
    const at = `http://127.0.0.1:${d.port}`, alias = `http://localhost:${d.port}`;
    const drafted = { ...contractFor([d.round.pubkey, otherPk], 1000n, [at]), gameId: g.gameId, protocolVersion: 40,
      simCoreHash: fromHex(core.hash), configHash: fromHex([...core.configs.keys()][0]), minScore: 2 };
    const versions = Array.from({ length: 40 }, (_, i) => i + 1);
    const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { endpoints: [`ws://127.0.0.1:${d.port}`, alias],
      hostedGames: [g.gameId], protocolVersions: versions, signers: [d.round.identity.secret, other] }).censusRoot };
    const rid = toHex(roundId(c));
    d.round.open(c);
    const seatKey = toHex(d.round.pubkey), otherKey = toHex(otherPk);
    // the other key "answers" at localhost:<port> - the same seat, which proves its own key there, not the other's
    const committee = [{ node: seatKey, endpoint: at }, { node: otherKey, endpoint: alias }];
    const hosters = handoffHosters({ roundId: rid, committee });
    forgetProofs();
    const pick = await handoffPickHoster({ hosters, prove: (o) => handoffProveAt(o, { verify }) });
    assert.equal(pick.ok, true, pick.why);
    assert.equal(pick.hoster.node, seatKey);
    assert.equal(pick.hoster.origin, at);
    const passedOther = pick.passed.find((p) => p.node === otherKey);
    if (passedOther) assert.match(passedOther.why, /proves another node key/, 'the alias proves the seat\'s key, not the other node\'s');
    const h = handoffMake({ roundId: rid, entryId: 'cd'.repeat(32), gameId: g.gameId, clientHash: sha(client), sessionKeyPkcs8: '30'.repeat(48), committee,
      name: 'p', hoster: pick.hoster, expiresMs: Date.now() + 3600000, back: 'http://127.0.0.1:1/login/' });
    const url = handoffPlayUrl(pick.hoster.origin, h);
    assert.ok(url.startsWith(`${at}/play/${rid}#arena-handoff=`));
    const r = await fetch(url.replace(/#.*/, ''));
    assert.equal(r.status, 200, await r.clone().text());
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), client);
    assert.equal(handoffDecode(new URL(url).hash).handoff.session, '30'.repeat(48));
    // no result signed yet for that entry: the page says so, from the committee's records
    const res = await handoffSignedResult({ roundId: rid, entryId: 'cd'.repeat(32), committee, verify });
    assert.equal(res.ok, false);
    assert.match(res.why, /no node of the committee has signed/);
  } finally { await d.close(); }
});
