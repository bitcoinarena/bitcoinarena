// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Kanban #4731 (audit wf20 d1 reorg/installer 1): the chain bridge (Electrum mode) takes a tip header whose proof of work is checked only against the
// bits the header itself names. One hostile Electrum server (the saved one, or a listed fallback the bridge moves to after one
// failure) writes bits 0x207fffff (regtest's limit, ~1 hash per header), names any height it likes as the tip, and the seat's
// getblockcount / getblockhash / getbestblockhash follow it - the real headers near that height are dropped as a "reorg".
// Safe behaviour: a header whose target is above testnet4's proof-of-work limit (bits 0x1d00ffff) is no header; the tip stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createBridge, powOk } from '../src/chain-bridge.js';
import { TESTNET4_GENESIS } from '../src/chain-test.js';

const G_HEADER = '0100000000000000000000000000000000000000000000000000000000000000000000004e7b2b9128fe0291db0693af2ae418b767e657cd407e80cb1434221eaea7a07a046f3566ffff001dbb0c7817';
const sha256d = (b) => createHash('sha256').update(createHash('sha256').update(b).digest()).digest();

// a header nobody mined: prev = genesis, bits 0x207fffff, a nonce found in a few tries
function forged() {
  const h = Buffer.alloc(80);
  h.writeInt32LE(0x20000000, 0);
  Buffer.from(TESTNET4_GENESIS, 'hex').reverse().copy(h, 4);
  h.writeUInt32LE(1714777861 + 600, 68);
  h.writeUInt32LE(0x207fffff, 72);
  for (let n = 0; ; n++) { h.writeUInt32LE(n, 76); if (powOk(h)) return h; }
}

test('a tip header the bridge takes must carry real testnet4 work, not a target its author wrote down', async () => {
  const fake = forged();
  const fakeHash = Buffer.from(sha256d(fake)).reverse().toString('hex');
  const FAKE_TIP = 200000;
  let hostile = false;
  const session = async () => ({
    call: async (m, p) => {
      if (m === 'blockchain.headers.subscribe') return hostile ? { height: FAKE_TIP, hex: fake.toString('hex') } : { height: 0, hex: G_HEADER };
      if (m === 'blockchain.block.header' && p[0] === 0) return G_HEADER;
      throw new Error('no such');
    },
    close: () => {},
  });
  const b = createBridge({ electrum: { host: 'e', port: 1, tls: false }, home: mkdtempSync(join(tmpdir(), 'wf20-bridge-')), session, fetcher: async () => new Response('', { status: 404 }) });
  assert.equal(await b.call('getblockcount'), 0, 'the honest tip');
  hostile = true;
  let tip = null, best = null;
  try { tip = await b.call('getblockcount'); } catch { /* refused: safe */ }
  try { best = await b.call('getbestblockhash'); } catch { /* refused: safe */ }
  b.close();
  assert.notEqual(tip, FAKE_TIP, `the seat's tip jumped to the forged height ${tip} (bits 0x207fffff, no work done)`);
  assert.notEqual(best, fakeHash, 'the seat\'s best block is a header nobody mined');
});

test('a refused tip header leaves the tip where it was: getblockhash does not reach the forged height (kanban #4731)', async () => {
  const fake = forged();
  let hostile = false;
  const session = async () => ({
    call: async (m, p) => {
      if (m === 'blockchain.headers.subscribe') return hostile ? { height: 200000, hex: fake.toString('hex') } : { height: 0, hex: G_HEADER };
      if (m === 'blockchain.block.header' && p[0] === 0) return G_HEADER;
      throw new Error('no such');
    },
    close: () => {},
  });
  const b = createBridge({ electrum: { host: 'e', port: 1, tls: false }, home: mkdtempSync(join(tmpdir(), 'a4731-bridge-')), session, fetcher: async () => new Response('', { status: 404 }) });
  assert.equal(await b.call('getblockcount'), 0);
  hostile = true;
  await assert.rejects(b.call('getblockcount'), /easier than testnet4 allows/);
  await assert.rejects(b.call('getblockhash', [199999]), /out of range/, 'the refused height is not the tip');
  hostile = false;
  assert.equal(await b.call('getblockhash', [0]), TESTNET4_GENESIS, 'the genesis header held is kept');
  b.close();
});
