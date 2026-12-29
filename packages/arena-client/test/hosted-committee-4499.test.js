// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HOSTED ROUND'S COMMITTEE AT ITS ADDRESSES (kanban #4499, found by #4498 on rc2 3d60291f0): checkedCensusFor answers the census ENTRIES
// (an array); index.html read `census.entries` off it - Array.prototype.entries, a function - and seatEndpointsOf threw
// "(entries || []).find is not a function", so every Play of a hosted round was refused. index.html's two readers, run as written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { seatEndpointsOf } from '../src/bootstrap.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const grab = (name) => {
  const m = new RegExp(`(window\\.${name} = async \\(roundIdHex, round, nodes[^)]*\\) => \\{[\\s\\S]*?\\n    \\};)`).exec(PAGE);
  assert.ok(m, name + ' is in index.html');
  return m[1];
};

test('ARENA_HOSTED_COMMITTEE and ARENA_COMMITTEE_SEATS find the drawn nodes in the checked census entries', async () => {
  const k1 = new Uint8Array(32).fill(1), k2 = new Uint8Array(32).fill(2);
  const entries = [{ pubkey: k1, advert: { endpoint: 'https://n1.example' } }, { pubkey: k2, advert: { endpoint: 'https://n2.example' } }];
  const w = { ARENA_ANNOUNCED: null, console: { log() {} } };
  w.window = w;
  const ctx = vm.createContext({ window: w, location: { hostname: 'arena.example' }, console: w.console, Promise, Error,
    // the page's own timeouts stay pending once the answer is in: unref'd, they do not hold the file open for their 60 s (kanban #7585)
    setTimeout: (f, ms) => setTimeout(f, ms).unref(),
    prepRound: () => ({ signer: Promise.resolve({ signerNodes: [k2], derived: { committees: { game: [k1, k2] } } }) }),
    ARENACLIENT: { checkedCensusFor: () => entries, seatEndpointsOf, toHex, localHostName: () => false } });
  vm.runInContext(grab('ARENA_HOSTED_COMMITTEE') + '\n' + grab('ARENA_COMMITTEE_SEATS'), ctx);
  const hosted = await w.ARENA_HOSTED_COMMITTEE('ab', {}, []);
  assert.deepEqual(hosted.map((x) => ({ ...x })), [{ node: toHex(k1), endpoint: 'https://n1.example', advert: 'https://n1.example' }, { node: toHex(k2), endpoint: 'https://n2.example', advert: 'https://n2.example' }]);
  // #7797: ahead of its seating certificate the drawn seats, as many as play; the draw that asks for the certificate is not asked
  const asks = []; ctx.prepRound = () => { throw new Error('not asked'); }; ctx.ARENACLIENT.clientCommittee = async (id, c, n, o) => { asks.push(o.compare); return { ok: true, drawn: { game: [k2, k1] }, seating: { game: { missing: true, refused: [] } } }; };
  assert.deepEqual((await w.ARENA_HOSTED_COMMITTEE('ab', { gameVerifySlots: 1 }, [], { ahead: true })).map((x) => x.node), [toHex(k2)]); assert.deepEqual(asks, [false]);
  ctx.ARENACLIENT.clientCommittee = async () => ({ ok: false, why: 'no headers' }); await assert.rejects(w.ARENA_HOSTED_COMMITTEE('ab', { gameVerifySlots: 1 }, [], { ahead: true }));
  ctx.prepRound = () => ({ signer: Promise.resolve({ signerNodes: [k2], derived: { committees: { game: [k1, k2] } } }) });
  assert.deepEqual([...await w.ARENA_COMMITTEE_SEATS('ab', {}, [])], ['https://n2.example']);
});
