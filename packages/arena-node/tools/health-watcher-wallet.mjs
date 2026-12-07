// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER'S POSTING WALLET (kanban #4475, after #4474: on 2026-12-06 the duty posting wallet blwp-tn4-bonds ran dry - 299 sat,
// "EMERGENCY NOT POSTED" - and no 12-07 posting went out until a hand top-up). Each pass reads the wallet's balance (getbalances, read
// only - the watcher never sends from it here) and what a day of postings costs: the larger of the estimate (HW_WALLET_POSTS_PER_DAY
// postings of HW_WALLET_POST_VSIZE vB at the bump cap HW_WALLET_FEE_CAP sat/vB) and what the wallet really spent a day over the last
// HW_WALLET_HIST_DAYS days (its confirmed sends: fee plus amount, each txid once). Below HW_WALLET_DAYS (10) days of postings it is a
// problem, alerted once seen HW_CONFIRM_PASSES passes in a row; every pass logs one plain line "wallet: <name> <sat> sat = <days> days".

export function walletConfig(env = process.env) {
  const n = (k, d) => (env[k] != null && env[k] !== '' ? Number(env[k]) : d);
  return {
    on: env.HW_WALLET_CHECK !== '0',
    cli: (env.HW_WALLET_CLI || '/srv/arena/bitcoin-31.3/bin/bitcoin-cli -datadir=/srv/arena/tn4').split(' '),
    wallet: env.HW_DUTY_WALLET || 'blwp-tn4-bonds',
    days: n('HW_WALLET_DAYS', 10), postsPerDay: n('HW_WALLET_POSTS_PER_DAY', 3), postVsize: n('HW_WALLET_POST_VSIZE', 230),
    feeCap: n('HW_WALLET_FEE_CAP', 8), histDays: n('HW_WALLET_HIST_DAYS', 7),
  };
}

/** The wallet as bitcoin-cli prints it: getbalances (JSON) and listtransactions "*" N (JSON) -> { sat, pendingSat, spentSat, txs }. */
export function parseWallet(balancesText, txsText, nowMs, c) {
  const b = JSON.parse(balancesText);
  const sat = Math.round(Number(b.mine.trusted) * 1e8);
  const pendingSat = Math.round(Number(b.mine.untrusted_pending || 0) * 1e8);
  const fromS = (nowMs - c.histDays * 86400000) / 1000, by = new Map();
  for (const x of JSON.parse(txsText || '[]')) {
    if (x.category !== 'send' || !(x.confirmations > 0) || !(x.time >= fromS)) continue;
    const t = by.get(x.txid) || { fee: 0, amount: 0 };
    t.fee = Math.round(-Number(x.fee || 0) * 1e8);              // the same fee on every row of the tx
    t.amount += Math.round(-Number(x.amount || 0) * 1e8);       // each output that left the wallet
    by.set(x.txid, t);
  }
  let spentSat = 0;
  for (const t of by.values()) spentSat += t.fee + t.amount;
  return { sat, pendingSat, spentSat, txs: by.size };
}

/** Reads the wallet with run(cmd, args, timeoutMs) -> stdout: two read-only calls, nothing is sent. */
export async function readWallet(run, c, nowMs) {
  const [cmd, ...base] = c.cli, W = [...base, `-rpcwallet=${c.wallet}`];
  const bal = await run(cmd, [...W, 'getbalances'], 30000);
  const txs = await run(cmd, [...W, 'listtransactions', '*', '500'], 30000);
  return parseWallet(bal, txs, nowMs, c);
}

/** What a day of postings costs, in sat: the estimate at the bump cap or the measured spend a day, the larger. */
export function daySat(w, c) {
  const estimate = c.postsPerDay * c.postVsize * c.feeCap;
  const measured = Math.round((w.spentSat || 0) / c.histDays);
  return Math.max(estimate, measured);
}

const k = (x) => Math.round(x).toLocaleString('en-US');

/** The plain log line. */
export function walletLine(w, c) {
  if (!w) return null;
  if (w.error) return `${c.wallet} not read: ${w.error}`;
  const d = daySat(w, c);
  return `${c.wallet} ${k(w.sat)} sat${w.pendingSat ? ` (+${k(w.pendingSat)} pending)` : ''} = ${(w.sat / d).toFixed(1)} days at ${k(d)} sat/day (${k(w.spentSat)} sat spent in ${c.histDays} d)`;
}

/** The problem, if any: below c.days of postings, or not read. */
export function assessWallet(w, c, problems, streak, confirm) {
  if (!w) return;
  if (w.error) {
    const n = streak('wallet-unread', true);
    problems.push({ key: 'wallet-unread', ticket: '4475', title: `posting wallet ${c.wallet} not read`, lines: [String(w.error).slice(0, 200)],
      tried: ['nothing'], needs: 'bitcoind / wallet checked', alert: n >= confirm });
    return;
  }
  const d = daySat(w, c), need = c.days * d;
  if (w.sat >= need) return;
  const n = streak('wallet-low', true);
  problems.push({ key: 'wallet-low', ticket: '4475', title: `posting wallet ${c.wallet}: ${k(w.sat)} sat, ${(w.sat / d).toFixed(1)} days of postings (< ${c.days})`,
    lines: [`a day costs ~${k(d)} sat; ${c.days} days need ${k(need)} sat`],
    tried: ['nothing (no automatic top-up)'], needs: `top-up of ${c.wallet} (e.g. from fed2-bonds), see #4474`, alert: n >= confirm });
}
