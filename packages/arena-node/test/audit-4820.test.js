// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4820 - wf20 f0-reorg-halt-1: a kept slash intent (path B) whose block is taken back by a reorg, while the accused node's own
// path A spend (the bond matured: <maturity> CLTV <node_key> CHECKSIG, bond-script.js) confirms in the new chain instead.
// The bond IS spent - but not by the arbitration set. resumeSlashIntent reads "bond spent" as "the recorded slash"
// (the #1257 comment: "only this set signs a spend of it"), so the arbiter books the slash as posted, drops its intent,
// and payOutSlash then looks for an escrow that never existed. Same for resumeIntent of the escrow spend whose input
// (path B's escrow output) vanished with the reorg: gettxout null is read as "spent by us".
// SAFE: a spent bond/input with no trace of the recorded transaction is not "posted".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resumeSlashIntent, resumeIntent } from '../src/arbiter.js';

const A = 'aa'.repeat(32);                       // the recorded path B slash
const OWNER = 'cc'.repeat(32);                   // the accused node's path A spend that won the reorg
const BOND = { txid: 'bb'.repeat(32), vout: 0 };

// the arbiter's bitcoind after the reorg: A is nowhere (not in a block, not in the mempool: its input is spent by OWNER),
// the bond output is spent (by OWNER), and A's bytes are refused as a double spend
const afterReorg = async (m, p) => {
  if (m === 'getrawtransaction') { if (p[0] === OWNER) return '02cc'; throw new Error('No such mempool or blockchain transaction'); }
  if (m === 'gettxout') return null;
  if (m === 'gettxspendingprevout') return [{ txid: p[0][0].txid, vout: p[0][0].vout }];
  if (m === 'testmempoolaccept') return [{ txid: A, allowed: false, 'reject-reason': 'bad-txns-inputs-missingorspent' }];
  if (m === 'getblockcount') return 101;
  if (m === 'getblockhash') return `h${p[0]}`;
  if (m === 'getblock') return { tx: p[0] === 'h101' ? [OWNER] : [] };   // the new chain holds OWNER's path A spend, not A
  throw new Error(`no ${m}`);
};

test('wf20-f0-1 a bond spent by the accused (path A) after the slash was reorged out is not the recorded slash posted', async () => {
  const intent = { txid: A, hex: '02aa', bond: BOND, slashHeight: 100 };
  const r = await resumeSlashIntent(afterReorg, intent);
  console.log('  MEASURED resumeSlashIntent after reorg + path A spend:', JSON.stringify(r));
  assert.equal(r.step, 'lost', JSON.stringify(r));
  assert.notEqual(r.step, 'posted', `the arbiter books slash ${A.slice(0, 8)} as posted though it is on no chain: "${r.why}"`);
});

test('wf20-f0-1 an escrow spend whose input (path B escrow) vanished in a reorg is not inferred as sent', async () => {
  const ESC = 'dd'.repeat(32);
  const r = await resumeIntent(afterReorg, { txid: ESC, hex: '02dd' }, { txid: A, vout: 1 });
  console.log('  MEASURED resumeIntent, input tx gone:', JSON.stringify(r));
  assert.equal(r.ok, false); assert.equal(r.lost, true);
  assert.notEqual(r.inferred, true, 'an input whose own transaction is gone is read as "spent by this set"');
});

test('kanban #4820 the recorded transaction found as the spender is still posted: in the mempool, or in a block above its slash height', async () => {
  const intent = { txid: A, hex: '02aa', bond: BOND, slashHeight: 100 };
  const inMempool = async (m, p) => (m === 'gettxspendingprevout' ? [{ ...p[0][0], spendingtxid: A }] : afterReorg(m, p));
  assert.equal((await resumeSlashIntent(inMempool, intent)).step, 'posted');
  const asked = [];
  const inBlock = async (m, p) => { if (m === 'getblock') { asked.push(p[0]); return { tx: p[0] === 'h100' ? [A] : [] }; } return afterReorg(m, p); };
  assert.equal((await resumeSlashIntent(inBlock, intent)).step, 'posted');
  assert.deepEqual(asked, ['h101', 'h100'], 'from the tip down, no lower than the slash height');
  const other = async (m, p) => (m === 'gettxspendingprevout' ? [{ ...p[0][0], spendingtxid: OWNER }] : afterReorg(m, p));
  const r = await resumeSlashIntent(other, intent);
  assert.equal(r.step, 'lost'); assert.match(r.why, /not by the recorded/);
});
