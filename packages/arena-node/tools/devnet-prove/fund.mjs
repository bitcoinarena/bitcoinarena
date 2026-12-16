// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DEPOSIT AS A PLAYER MAKES IT (kanban #5126): the lobby's Deposit, an amount, the invoice shown, paid by a devnet lnd (lncli), the balance seen
import { spawnSync } from 'node:child_process';
import { log, text, shot, PLAN } from './lib.mjs';

const LND = process.env.LND_BIN, D = process.env.DEVNET_DIR;
const RPC = { a: PLAN.lnd.a.rpc, b: PLAN.lnd.b.rpc, c: PLAN.lnd.c.rpc };
export const lncli = (x, ...a) => { const r = spawnSync(`${LND}/lncli`, [`--lnddir=${D}/lnd-${x}`, `--rpcserver=127.0.0.1:${RPC[x]}`, '--network=regtest', ...a], { encoding: 'utf8', timeout: 90000 });
  try { return JSON.parse(r.stdout); } catch { return { raw: String(r.stdout || r.stderr).slice(-300) }; } };
/** Pay a BOLT11 from whichever devnet lnd is not its payee (B pays through gateway A, A through B). */
export function payInvoice(invoice) {
  const dest = lncli('c', 'decodepayreq', invoice).destination;
  const order = lncli('b', 'getinfo').identity_pubkey === dest ? ['a'] : lncli('a', 'getinfo').identity_pubkey === dest ? ['b'] : ['b', 'a'];
  const tries = [];
  for (let i = 0; i < 3; i++) for (const from of order) {
    const r = lncli(from, 'payinvoice', '--force', '--timeout=60s', '--json', invoice);
    tries.push({ from, status: r.status || null, why: r.failure_reason || (r.raw ? r.raw.slice(-120) : null) });
    if (r.status === 'SUCCEEDED') return { from, status: r.status, tries };
    spawnSync('sleep', ['5']);
  }
  return { status: 'FAILED', tries };
}
export const balanceOf = (p) => p.evaluate(() => (document.querySelector('.wb-bal') || {}).innerText || '').catch(() => '');
const sats = (t) => { const m = String(t || '').replace(/[,\s ]/g, '').match(/(\d+)sat/); return m ? Number(m[1]) : null; };

export async function fund(P, OUT, amountLabel = '10,000 sat') {
  const p = P.p;
  for (let i = 0; i < 60 && /Opening|–/.test(await balanceOf(p)); i++) await p.waitForTimeout(2000);
  const before = sats(await balanceOf(p));
  await p.locator('#arena-wb-deposit').click({ timeout: 30000 });
  await p.locator('button', { hasText: amountLabel }).first().click({ timeout: 30000 }).catch(() => log(P.tag, 'no amount button', amountLabel));
  let inv = null;
  for (let i = 0; i < 40 && !inv; i++) {
    await p.waitForTimeout(1500);
    inv = await p.evaluate(() => { const m = document.body.innerText.match(/lnbcrt[0-9a-z]+/i); return m ? m[0] : null; });
  }
  if (!inv) { await shot(p, OUT, P.tag + '-no-invoice'); throw new Error(P.tag + ' no invoice shown: ' + (await text(p)).slice(-300)); }
  await shot(p, OUT, P.tag + '-invoice');
  const t1 = Date.now(); const paid = payInvoice(inv); log(P.tag, 'invoice paid', JSON.stringify(paid), inv.slice(0, 24));
  let after = before;
  for (let i = 0; i < 60; i++) { await p.waitForTimeout(2000); after = sats(await balanceOf(p)); if (after && after > (before || 0)) break; }
  const s = Math.round((Date.now() - t1) / 1000);
  await shot(p, OUT, P.tag + '-funded');
  await p.locator('.dep-close').click({ timeout: 5000 }).catch(() => {});
  log(P.tag, 'balance', before, '->', after, `${s} s after paying`);
  return { before, after, seconds: s, paid };
}
