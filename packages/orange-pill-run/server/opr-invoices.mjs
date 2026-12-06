// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ENTRY INVOICE (kanban #3248): 100 testnet sats per attempt, a Lightning invoice of one testnet4 lnd, called the way the faucet calls its
// lnds (tools/faucet.mjs lncli: --lnddir, --network, --rpcserver; FAUCET_PAYERS=<lnddir>|<rpc host:port>): OPR_LNCLI, OPR_LND=<lnddir>|<rpc host:port>,
// OPR_LN_NETWORK (testnet4). An attempt token is given only after lnd says the invoice is SETTLED for at least the entry.
// THE NETWORK (kanban #4059): an invoice is taken only with its network's test prefix - testnet/testnet4 lntb, signet lntbs, regtest lnbcrt (the
// devnet's lnd) - and a mainnet invoice (lnbc) never; a network with no test prefix (mainnet, simnet, unknown) is refused when the invoices are made.
//   create({ sats, memo, expirySeconds }) -> { hash, invoice }
//   lookup(hash) -> { state: 'OPEN' | 'SETTLED' | 'CANCELED' | 'ACCEPTED', paidMsat, settleMs }
//   cancel(hash) (kanban #4060: lncli cancelinvoice, for an invoice still open when its run no longer counts it)
import { execFile } from 'node:child_process';

// BOLT 11 prefixes ("ln" + the network's part): the amount (a digit) or the separator "1" follows, so lntb never takes lntbs and lnbcrt never lnbc
const TEST_PREFIX = { testnet: 'lntb', testnet4: 'lntb', signet: 'lntbs', regtest: 'lnbcrt' };

export function lncliInvoices({ lncli, lnd, network = 'testnet4' } = {}) {
  if (!lncli || !lnd) throw new Error('entry invoices need OPR_LNCLI and OPR_LND');
  if (!Object.hasOwn(TEST_PREFIX, network)) throw new Error(`entry invoices need a test network (OPR_LN_NETWORK ${Object.keys(TEST_PREFIX).join(', ')}), not ${JSON.stringify(String(network)).slice(0, 40)}`);
  const ofNetwork = new RegExp(`^${TEST_PREFIX[network]}[0-9]`);
  const [dir, rpcserver] = String(lnd).split('|');
  const call = (args) => new Promise((resolve, reject) => execFile(lncli, [`--lnddir=${dir}`, `--network=${network}`, `--rpcserver=${rpcserver}`, ...args],
    { timeout: 20000, maxBuffer: 4 << 20 }, (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim().slice(0, 200))) : resolve(JSON.parse(String(out))))));
  return {
    async create({ sats, memo, expirySeconds }) {
      // THE SERVICE'S EXPIRY, AS IS (kanban #4060): no 60 s floor (#3248's, from when the invoice lived as long as the run) - since #3603 the entry
      // counts only within 30 s, so an invoice living longer took payments the run no longer counted. 0 would be lnd's default day: refused
      const expiry = Math.floor(Number(expirySeconds));
      if (!(expiry >= 1)) throw new Error('an entry invoice needs an expiry of at least 1 s');
      const r = await call(['addinvoice', `--amt=${sats}`, `--memo=${memo}`, `--expiry=${expiry}`]);
      if (!/^[0-9a-f]{64}$/.test(String(r.r_hash)) || !ofNetwork.test(String(r.payment_request))) throw new Error(`lnd made no ${network} invoice`);
      return { hash: r.r_hash, invoice: r.payment_request };
    },
    // kanban #4060: an invoice still open when its run is marked "entry not paid" is closed, so a later payment cannot settle it
    async cancel(hash) {
      if (!/^[0-9a-f]{64}$/.test(String(hash))) throw new Error('no hash');
      await call(['cancelinvoice', hash]);
    },
    async lookup(hash) {
      if (!/^[0-9a-f]{64}$/.test(String(hash))) throw new Error('no hash');
      const r = await call(['lookupinvoice', hash]);
      return { state: String(r.state || ''), paidMsat: Number(r.amt_paid_msat || 0), settleMs: Number(r.settle_date || 0) * 1000 || null };
    },
  };
}
