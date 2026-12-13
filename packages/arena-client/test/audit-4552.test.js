// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4552 (wf20 c0-page-attest-1, gap in #2542): rebuildTable checks this pick's STAKE against the round contract, but still takes its fee and
// donation from the seat's own row. One seat writes the winner's row with fee 0 (or fee = stake - 1 msat), rebuilds consistently, and
// the page shows an inflated (or zero) win as 'verified'. The fee of a market entry is the page's own rule: entryFeeMsat(stake, bps).
import './held-games-3967.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign as edSign } from 'node:crypto';
import { marketForRound, checkAttestation, marketLines } from '../src/market.js';
import { MARKET } from '../../arena-node/test/plugins/market/index.js';
import { encodeAttestation, attestationBodyId, pariMutuelTable } from '../../arena-protocol/src/attested.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const ROUND_ID = b32(0x77);
const CONTRACT = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), networkId: NETWORK_ID_REGTEST, stakeMsat: 1_000_000n };
const signBody = (body, keys) => ({ ...body, signatures: keys.map((k) => ({ key: k.pubkey, signature: new Uint8Array(edSign(null, Buffer.from(attestationBodyId(body)), k.key)) })) });
const asJson = (t) => JSON.parse(JSON.stringify(t, (k, v) => (typeof v === 'bigint' ? String(v) : v)));

test('a verified line never pays this pick on a fee other than the market\'s own rule', async () => {
  const market = marketForRound(CONTRACT);
  const rid = toHex(ROUND_ID);
  const [A0, , A2] = MARKET.attestors;
  const check = await checkAttestation({ attestationHex: toHex(encodeAttestation(signBody({ roundId: ROUND_ID, outcome: 0, observedAtMs: 1n }, [A0, A2]))), market, roundIdHex: rid });
  assert.equal(check.verified, true);
  const bps = market.fee.nodeBps + market.fee.donationBps;
  const fee = entryFeeMsat(1_000_000n, bps);
  const honest = [{ entryId: 'aa'.repeat(32), stakeMsat: 1_000_000n, feeMsat: fee, donationMsat: 0n, pick: 0 },
    { entryId: 'cc'.repeat(32), stakeMsat: 1_000_000n, feeMsat: fee, donationMsat: 0n, pick: 0 },
    { entryId: 'bb'.repeat(32), stakeMsat: 1_000_000n, feeMsat: fee, donationMsat: 0n, pick: 1 }];
  const line = (rows) => marketLines({ picks: [{ roundIdHex: rid, entryIdHex: 'aa'.repeat(32), market, pick: 0, stakeMsat: 1_000_000n, entryCloseMs: 0 }],
    outcomes: new Map([[rid, { state: 'ATTESTED', label: 'x', final: true, table: asJson(pariMutuelTable({ entries: rows, outcome: 0 })), check }]]) })[0];
  const h = line(honest);
  console.log('  HONEST:', h.state, h.text);
  // ONE SEAT'S TABLE: this winner's own row with fee 0 (net = whole stake) - or fee = stake - 1 (net 1 msat) - the rest as it is
  const up = line([{ ...honest[0], feeMsat: 0n }, honest[1], honest[2]]);
  const down = line([{ ...honest[0], feeMsat: 999_999n }, honest[1], honest[2]]);
  console.log('  FORGED UP  :', up.state, up.text);
  console.log('  FORGED DOWN:', down.state, down.text);
  for (const l of [up, down])
    assert.ok(!(l.state === 'won' && l.gainMsat !== h.gainMsat),
      `one seat's fee for this pick (fee ${fee} msat by the market's rule) changed a verified win: ${h.text}  ->  ${l.text}`);
});
