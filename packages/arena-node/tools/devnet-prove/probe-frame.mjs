// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #5411 THE WALLET FRAME'S RULES, LIVE: a pocket funded under a session key of this script's choice on an open paid round, then asks that must be
// dropped or refused (another origin, a repeated ask id, pay over the pocket / with no wallet connection, pay after expiry) and a return after
// expiry that must be taken. usage: probe-frame.mjs <engine> <out> <round id> <another origin's page url> <entry close ms>
import { writeFileSync } from 'node:fs';
import { browser, player, shot, log } from './lib.mjs';
import { fund, lncli } from './fund.mjs';
const [E, OUT, ROUND, OTHER, CLOSE] = process.argv.slice(2);
const R = { steps: [] }; const step = (n, v) => { R.steps.push({ n, ...v }); log('STEP', n, JSON.stringify(v).slice(0, 700)); writeFileSync(`${OUT}/result-${E}.json`, JSON.stringify(R, null, 1)); };
const b = await browser(E);
try {
  const P = await player(b, 'F', OUT, { seatIdx: 3 }); const p = P.p;
  // every seat's answer to a pocket ticket ask, as the frame got it
  p.on('response', async (r) => { if (!/\/pocket-ticket$/.test(r.url())) return; let body = ''; try { body = (await r.text()).slice(0, 300); } catch { body = '(no body)'; } log('TICKET-ANSWER', r.url().replace(/^https:\/\/127\.0\.0\.1:/, ':'), r.status(), body); });
  p.on('requestfailed', (r) => { if (/\/pocket-ticket$/.test(r.url())) log('TICKET-FAILED', r.url().replace(/^https:\/\/127\.0\.0\.1:/, ':'), (r.failure() || {}).errorText); });
  for (let i = 0; i < 3; i++) { const fd = await fund(P, OUT, '5,000 sat'); step('funded', fd); if (fd && fd.after > 0) break; await p.waitForTimeout(20000); }
  for (let i = 0; i < 60 && !(await p.evaluate(() => !!(window.ARENA_POCKET && window.ARENA_POCKET.state && window.ARENA_POCKET.state.paired))); i++) await p.waitForTimeout(1000);
  await p.evaluate(() => {
    window.__ask = (ask, args, id) => new Promise((res) => {
      const f = [...document.querySelectorAll('iframe')].find((x) => /wallet\.html/.test(x.src)); if (!f) return res({ none: 'no wallet frame' });
      const origin = new URL(f.src).origin; const rid = id || ('probe-' + Math.random().toString(36).slice(2));
      const on = (ev) => { if (ev.origin !== origin || !ev.data || ev.data.id !== rid) return; removeEventListener('message', on); res(ev.data); };
      addEventListener('message', on); f.contentWindow.postMessage({ proto: 'arena-wallet/1', id: rid, ask, args }, origin);
      setTimeout(() => { removeEventListener('message', on); res({ timeout: true }); }, 150000);
    });
  });
  // the round's contract bytes from a seat (GET /round), its entry close given by the caller (the runner's open-paid answer)
  const hex = Buffer.from(await (await fetch(`http://127.0.0.1:${(await import('./lib.mjs')).PLAN.nodes[0]}/round?id=${ROUND}`)).arrayBuffer()).toString('hex');
  const row = { id: ROUND, close: Number(CLOSE), hex };
  if (!row) throw new Error('round ' + ROUND + ' not in the lobby rows');
  step('round', { id: row.id.slice(0, 16), closeIn: Math.round((row.close - Date.now()) / 1000) });
  const SESSION = 'ab'.repeat(32), OTHERS = 'cd'.repeat(32);
  step('balance before', await p.evaluate(() => window.__ask('balance', {})));
  const f1 = await p.evaluate(({ hex, s }) => window.__ask('pocket.fund', { contract: hex, needMsat: '1000000', session: s, order: 100 + (Date.now() % 800) }), { hex: row.hex, s: SESSION });
  const ecash = f1 && f1.ecash;
  step('pocket.fund 1000 sat', { ok: f1.ok, why: f1.why || null, refusals: f1.refusals || null, amountMsat: f1.amountMsat, sigs: f1.ticket && f1.ticket.sigs && f1.ticket.sigs.length, scope: f1.scope && { mostMsat: f1.scope.mostMsat, expiryMs: f1.scope.expiryMs, origin: f1.scope.origin }, balance: f1.balance });
  if (!f1.ok) throw new Error('no pocket: ' + f1.why);
  const fr = f1.round;
  // ANOTHER ORIGIN: a page of another seat, framed in this lobby, asks the wallet frame to give the pocket back
  // a page of another origin (another seat's), answered here by the test browser itself: the seat's own pages refuse to be framed
  await p.context().route(OTHER, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>another origin</title><p>another origin</p>' }));
  await p.evaluate((u) => new Promise((res) => { const x = document.createElement('iframe'); x.id = 'probe-other'; x.src = u; x.onload = res; document.body.appendChild(x); setTimeout(res, 15000); }), OTHER);
  const other = p.frames().find((f) => f.url().startsWith(new URL(OTHER).origin));
  const oo = other ? await other.evaluate(({ round, s }) => new Promise((res) => {
    let got = null; addEventListener('message', (ev) => { if (ev.data && ev.data.id === 'probe-other-1') got = ev.data; });
    for (let i = 0; i < window.parent.frames.length; i++) { const fw = window.parent.frames[i]; if (fw !== window) fw.postMessage({ proto: 'arena-wallet/1', id: 'probe-other-1', ask: 'pocket.return', args: { round, session: s } }, '*'); }
    setTimeout(() => res({ answered: !!got, got, origin: location.origin }), 6000);
  }), { round: fr, s: SESSION }) : { none: 'other frame not loaded' };
  step('another origin asks pocket.return', oo);
  step('pockets after another origin', await p.evaluate(() => window.__ask('pockets', {})));
  // A REPEATED ASK ID: a stranger session (refused), then the same id with the right session - the first answer again, nothing moved
  const d1 = await p.evaluate(({ round, s }) => window.__ask('pocket.return', { round, session: s }, 'probe-dup-1'), { round: fr, s: OTHERS });
  const d2 = await p.evaluate(({ round, s }) => window.__ask('pocket.return', { round, session: s }, 'probe-dup-1'), { round: fr, s: SESSION });
  step('repeated ask id', { first: d1.why || d1, second: d2.why || d2, same: JSON.stringify(d1) === JSON.stringify(d2) });
  step('pockets after repeat', await p.evaluate(() => window.__ask('pockets', {})));
  const bolt = (lncli('b', 'addinvoice', '--amt', '2000') || {}).payment_request;
  const pay1 = await p.evaluate(({ round, s, bolt }) => window.__ask('pay', { round, session: s, bolt11: bolt }), { round: fr, s: SESSION, bolt });
  step('pay 2000 sat on a 1000 sat pocket, live', { invoice: !!bolt, ok: pay1.ok, why: pay1.why });
  step('balance with the pocket in play', await p.evaluate(() => window.__ask('balance', {})));
  await shot(p, OUT, 'pocket-in-play');
  const wait = row.close - Date.now() + 5000; if (wait > 0) { log('waiting for the entry close', Math.round(wait / 1000), 's'); await p.waitForTimeout(wait); }
  const pay2 = await p.evaluate(({ round, s, bolt }) => window.__ask('pay', { round, session: s, bolt11: bolt }), { round: fr, s: SESSION, bolt });
  step('pay after expiry', { ok: pay2.ok, why: pay2.why });
  const ret = await p.evaluate(({ round, s, ecash }) => window.__ask('pocket.return', { round, session: s, ecash }, 'probe-return-1'), { round: fr, s: SESSION, ecash });
  step('pocket.return after expiry (with its notes)', { ok: ret.ok, why: ret.why || null, balance: ret.balance });
  for (const after of [30, 90]) { await p.waitForTimeout(after === 30 ? 30000 : 60000); step(`balance ${after} s after the return`, await p.evaluate(() => window.__ask('balance', {}))); }
  step('pockets at the end', await p.evaluate(() => window.__ask('pockets', {})));
  await shot(p, OUT, 'pocket-returned');
} catch (e) { step('FAIL', { why: String(e.message).slice(0, 500) }); } finally { await b.close(); }
