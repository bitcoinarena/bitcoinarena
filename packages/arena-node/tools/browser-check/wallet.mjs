// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A made-up player wallet: the module the page loads as its lock client asks this process for every answer. No federation, no money.
import { createServer } from 'node:http';
import { sha256, toHex } from '../../../arena-protocol/src/hash.js';
import { arenaLockContractId, arenaLockFieldsFromJson, fallbackAfterFor } from '../../../arena-protocol/src/arena-lock.js';

const CALLS = ['balanceMsat', 'withdrawableMsat', 'issuingMsat', 'feeRule', 'lockCostMsat', 'pendingOutputs', 'gateways', 'lockSubmit',
  'lockAccepted', 'lockStatus', 'arenaLockSubmit', 'arenaLockAccepted', 'arenaLockStatus', 'recoverStuck', 'scanDeposits', 'lockKeptUnder', 'tweakFilter', 'tweaksReady', 'depositFor', 'receive', 'awaitReceive'];
const moduleOf = (url, federation, calls) => `const ask = async (name, args) => { const r = await fetch(${JSON.stringify(url)} + '/' + name, { method: 'POST', body: JSON.stringify(args) }); const j = await r.json(); if (j.why) throw new Error(j.why); return j.said; };
export class LockClient {
  static async join() { await ask('open', []); return new LockClient(); }
  static federationIdOf() { return ${JSON.stringify(federation)}; }
  static lockAllowanceMsat() { return '0'; }
  free() {}
${calls.map((c) => `  ${c}(...args) { return ask('${c}', args); }`).join('\n')}
}
export default async function init() {}
`;

/** `stops`: the first lock leaves the wallet, but the page is not told so ('submit': its transaction is not answered; 'accept': the seats' yes is not, until
 * `goOn()`). `keepsTags` false: a lock client that cannot find a lock again by the name the page gave it. */
export async function standUpWallet({ balanceSats, federation, opens = true, stops = null, keepsTags = true }) {
  const made = []; let balance = BigInt(balanceSats) * 1000n, count = 0, open;
  let goOn; const going = stops === 'accept' ? new Promise((ok) => { goOn = ok; }) : null, tags = new Map();
  const opened = opens ? null : new Promise((ok) => { open = ok; });
  const idOf = (what) => toHex(sha256(new TextEncoder().encode(what)));
  const COUNT = 1000;   // the guardians' block count
  const keep = (lock, tag) => { balance -= lock.outputs.reduce((sum, o) => sum + BigInt(o.amount_msat), 0n); made.push(lock); tags.set(tag, lock);
    return stops === 'submit' && made.length === 1 ? new Promise(() => {}) : JSON.stringify(lock); };
  const donated = (txid, from, donations, delta) => JSON.parse(donations || '[]').map((d, i) => ({ role: 'donation', out_idx: from + i, amount_msat: String(d.msat), computed_contract_id: idOf(`${txid} ${from + i}`), computed_expiration: COUNT + delta }));
  const said = {
    open: () => opened,
    balanceMsat: () => String(balance), withdrawableMsat: () => String(balance), issuingMsat: () => '0', pendingOutputs: () => '[]', gateways: () => '[]',
    receive: () => JSON.stringify({ invoice: `lnbcrt1${idOf(`made-up invoice ${++count}`)}`, operation: String(count) }), awaitReceive: () => new Promise(() => {}),   // an invoice nobody pays
    feeRule: () => JSON.stringify({ fee_ppm: 0, fee_base_msat: 0 }), lockCostMsat: (msat) => String(msat),
    lockSubmit: (point, stakeMsat, feeHash, feeMsat, claimPk, refundPk, delta, donations, tag) => {
      const txid = idOf(`made-up lock ${++count}`), rows = [['stake', stakeMsat], ...(BigInt(feeMsat) > 0n ? [['fee', feeMsat]] : [])];
      const outputs = rows.map(([role, msat], i) => ({ role, out_idx: i, amount_msat: String(msat), computed_contract_id: idOf(`${txid} ${i}`), computed_expiration: COUNT + delta }));
      return keep({ txid, claim_pk: claimPk, outputs: [...outputs, ...donated(txid, outputs.length, donations, delta)] }, tag);
    },
    // a lock to the seats' own keys: its id is the real one, as the page computes it too
    arenaLockSubmit: (stake, fee, delta, donations, tag) => {
      const txid = idOf(`made-up lock ${++count}`), expiration = COUNT + delta;
      const outputs = [['stake', stake], ...(fee ? [['fee', fee]] : [])].map(([role, json], i) => {
        const asked = JSON.parse(json), fallbackAfter = fallbackAfterFor(expiration, asked.stallBlocks, delta);
        return { role, out_idx: i, amount_msat: asked.amountMsat, computed_contract_id: toHex(arenaLockContractId(arenaLockFieldsFromJson({ ...asked, expiration, fallbackAfter }))), computed_expiration: expiration, computed_fallback_after: fallbackAfter }; });
      return keep({ arena: true, txid, outputs: [...outputs, ...donated(txid, outputs.length, donations, delta)] }, tag);
    },
    lockStatus: (txid, outIdx) => { const o = made.find((l) => l.txid === txid)?.outputs[outIdx]; return JSON.stringify({ block_count: COUNT, stored: o ? { contract_id: o.computed_contract_id, blocks_left: 144 } : null }); },
    lockKeptUnder: (tag) => JSON.stringify(tags.get(tag) ?? null),
    lockAccepted: async (json) => { await going; const { txid, outputs } = JSON.parse(json);
      const held = (role) => outputs.filter((o) => o.role === role).map((o) => ({ ...o, txid, ids_match: true, stored_contract_id: o.computed_contract_id }));
      return JSON.stringify({ stake: held('stake')[0], fee: held('fee')[0] || null, donations: held('donation') }); },
  };
  said.arenaLockAccepted = said.lockAccepted; said.arenaLockStatus = said.lockStatus;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const name = req.url.slice(1); let out;
    try { if (!said[name]) throw new Error(`the made-up wallet knows no ${name}`); out = { said: await said[name](...JSON.parse(Buffer.concat(chunks).toString())) }; } catch (e) { out = { why: e.message }; }
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(out));
  });
  await new Promise((ok, no) => server.once('error', no).listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { open, goOn, source: moduleOf(url, federation, CALLS.filter((c) => keepsTags || c !== 'lockKeptUnder')), made, close: () => { server.closeAllConnections(); server.close(); } };
}
