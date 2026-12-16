// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// UP OR DOWN (kanban #5126, the version's hosted client) through the real lobby on a devnet: two wallets, funded by Lightning; A places an order, sees its
// confirmation in the same tab, cancels it, places it again; B takes the other side; then the window, the outcome, the payout. 0 new pages.
//   node updown.mjs <chromium|webkit> <out dir> [phase: probe|play]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { browser, player, text, shot, log } from './lib.mjs';
import { fund } from './fund.mjs';

const ENGINE = process.argv[2] || 'chromium', OUT = process.argv[3], PHASE = process.argv[4] || 'play';
const R = { engine: ENGINE, t0: new Date().toISOString(), steps: [] };
const step = (name, v) => { R.steps.push({ name, at: new Date().toISOString(), ...v }); log('STEP', name, JSON.stringify(v).slice(0, 600)); writeFileSync(join(OUT, `result-${ENGINE}.json`), JSON.stringify(R, null, 1)); };
const frameOf = (P) => P.p.frames().find((f) => /\/play\/[0-9a-f]{64}/.test(f.url()));
const visibleButtons = (target) => target.evaluate(() => [...document.querySelectorAll('button, [role=button], input, select')].filter((e) => e.offsetParent !== null || e.getClientRects().length)
  .map((e) => `${e.tagName}#${e.id}.${String(e.className).slice(0, 40)}|${(e.innerText || e.value || e.getAttribute('aria-label') || '').trim().slice(0, 50)}|${[...e.attributes].filter((a) => a.name.startsWith('data-')).map((a) => a.name + '=' + a.value.slice(0, 12)).join(',')}`));

async function openUpDown(P) {
  await P.p.locator('button.tile', { hasText: 'Up or Down' }).first().click({ timeout: 60000 });
  for (let i = 0; i < 90 && !(frameOf(P) && await frameOf(P).$('#go').catch(() => null)); i++) await P.p.waitForTimeout(1000);
  const f = frameOf(P); if (!f) throw new Error(P.tag + ': no /play frame in this tab: ' + (await text(P.p)).slice(0, 300));
  await P.p.waitForTimeout(3000);
  return f;
}
const frameState = (f) => f.evaluate(() => { const L = window.ARENA_UPDOWN_V30 && window.ARENA_UPDOWN_V30.live; const t = (id) => (document.getElementById(id) || {}).textContent || null;
  return { q: t('q'), say: t('say'), status: t('status'), beat: t('beat'), now: t('now'), amt: (document.getElementById('amt') || {}).value,
    orders: L ? L.orders.map((o) => ({ side: o.side, sats: o.sats || o.amountSats || null, cancelled: !!o.cancelled, filled: o.filled || o.matched || null, id: String(o.id || o.entry || '').slice(0, 12) })) : null,
    cancels: [...document.querySelectorAll('[data-cancel]')].map((b) => b.getAttribute('data-cancel').slice(0, 12)) }; });

/** Click a control in the frame, then answer the lobby's confirmation (same tab) - returns its words. */
async function confirmInTab(P, clickInFrame, label) {
  const f = frameOf(P);
  await clickInFrame(f);
  let yes = null;
  for (let i = 0; i < 60 && !yes; i++) {
    await P.p.waitForTimeout(500);
    for (const fr of P.p.frames()) {
      const b = fr.locator('button:visible', { hasText: /^\s*(Confirm|Pay|Place|Yes|Cancel order|Sign)\b/ }).first();
      if (await b.count().catch(() => 0)) { yes = { fr, b }; break; }
    }
  }
  await shot(P.p, OUT, `${P.tag}-${label}-confirm`);
  if (!yes) { step(`${P.tag} ${label}: no confirmation shown`, { buttons: await visibleButtons(P.p) }); return null; }
  const words = (await yes.fr.evaluate(() => (document.getElementById('arena-confirm-words') || document.querySelector('[role=dialog]') || document.body).innerText.slice(0, 600))).replace(/\s+/g, ' ');
  const t = Date.now(), n0 = ((await frameState(f)).orders || []).length, c0 = ((await frameState(f)).orders || []).filter((o) => o.cancelled).length;
  await yes.b.click();
  // until the lobby's work is done: the order in this tab's list (or, for a cancel, marked cancelled)
  for (let i = 0; i < 120; i++) {
    await P.p.waitForTimeout(1000);
    const s = await frameState(f); const o = s.orders || [];
    if (o.length > n0 || o.filter((x) => x.cancelled).length > c0) break;
  }
  return { words, seconds: Math.round((Date.now() - t) / 1000) };
}

const b = await browser(ENGINE);
try {
  const A = await player(b, 'A', OUT);
  if (PHASE === 'probe') {
    step('A funded', await fund(A, OUT));
    const f = await openUpDown(A);
    await f.click('#gear'); await A.p.waitForTimeout(1000); step('A gear', { controls: await visibleButtons(f) }); await shot(A.p, OUT, 'A-gear');
    step('A frame', { url: f.url().slice(0, 120), state: await frameState(f), controls: await visibleButtons(f), lobbyControls: (await visibleButtons(A.p)).slice(-12), newPages: A.newPages.length });
    await shot(A.p, OUT, 'A-updown');
  } else {
    const B = await player(b, 'B', OUT);
    step('A funded', await fund(A, OUT));
    step('B funded', await fund(B, OUT));
    const fa = await openUpDown(A), fb = await openUpDown(B);
    step('both framed', { A: fa.url().slice(0, 100), B: fb.url().slice(0, 100), stateA: await frameState(fa) });
    await shot(A.p, OUT, 'A-market');
    // A: a LIMIT order (it rests in the book: it can be cancelled, and B can take it)
    await fa.click('#gear'); await A.p.waitForTimeout(500); await fa.click('[data-mode=limit]'); await A.p.waitForTimeout(800);
    step('A limit sheet', { controls: (await visibleButtons(fa)).filter((c) => /INPUT|SELECT|limit|exp|price|¢/i.test(c)) });
    await shot(A.p, OUT, 'A-limit-sheet');
    // A: an order, confirmed in this tab
    const side = (f, s) => f.click(s === 'Up' ? '#s0' : '#s1');   // the v32 sheet: Buy Up 50c / Buy Down 50c
    let w = await confirmInTab(A, async (f) => { await side(f, 'Up'); await f.click('#go'); }, 'order1');
    step('A order 1 confirmed', { words: w, state: await frameState(frameOf(A)), newPages: A.newPages.length });
    await shot(A.p, OUT, 'A-order1-placed');
    // A: the cancel, shown and used
    w = await confirmInTab(A, async (f) => { await f.locator('[data-cancel]').first().click({ timeout: 15000 }); }, 'cancel');
    step('A cancel', { words: w, state: await frameState(frameOf(A)) });
    await shot(A.p, OUT, 'A-cancelled');
    // A: the order again; B: the other side, which fills it
    w = await confirmInTab(A, async (f) => { await side(f, 'Up'); await f.click('#go'); }, 'order2');
    step('A order 2 confirmed', { words: w, state: await frameState(frameOf(A)) });
    w = await confirmInTab(B, async (f) => { await side(f, 'Down'); await f.click('#go'); }, 'order');
    step('B order confirmed', { words: w, state: await frameState(frameOf(B)) });
    await shot(B.p, OUT, 'B-order-placed');
    for (let i = 0; i < 12; i++) { await A.p.waitForTimeout(10000); const s = await frameState(frameOf(A)); if (s.orders && s.orders.some((o) => o.filled)) break; }
    step('after B', { A: await frameState(frameOf(A)), B: await frameState(frameOf(B)), newPagesA: A.newPages.length, newPagesB: B.newPages.length });
    await shot(A.p, OUT, 'A-filled'); await shot(B.p, OUT, 'B-filled');
  }
  R.newPages = A.newPages; R.csp = A.csp;
} catch (e) { step('FAIL', { why: e.message.slice(0, 600) }); }
writeFileSync(join(OUT, `result-${ENGINE}.json`), JSON.stringify(R, null, 1));
await b.close();
