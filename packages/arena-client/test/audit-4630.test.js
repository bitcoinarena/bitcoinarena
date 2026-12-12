// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4630, wf20 d0-page-h2h-1 (way around the #4152 fix): in a FREE head-to-head round of protocol 28+ the page reveals through revealWhenCertified with
// committee = null, and the honest seats answer GET /lock-set { required: false } (no lock set for a round without stake). #4152 made an unsigned
// certified set without the player's entry post the reveal anyway - but ONE seat of seven answering just { required: true } (no certificate, no
// void) still makes lockSetOfSeats say "required" (any one answer suffices) while six say it is not. The page then waits "certifying" until its own
// deadline + H2H_CLOCK_SKEW_MS, returns VOID and never posts its move: the honest player is FORFEIT (the opponent the lone revealer).
// Safe behaviour: one seat's unsigned "required" does not keep the page from posting the reveal the six other seats would take.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { revealWhenCertified } from '../src/head-to-head.js';

const roundIdHex = 'aa'.repeat(32), mine = '11'.repeat(32);
const nodes = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://tn4.example/guardian-${i}`);
const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

test('d0-page-h2h-1: one seat\'s bare { required: true } in a free protocol-28 round does not keep the page from revealing', async () => {
  const posted = [];
  const fetcher = async (url) => {
    const u = String(url);
    if (u.includes('/lock-set?')) return u.includes('guardian-4/') ? json(200, { required: true, void: false }) : json(200, { required: false });
    if (u.includes('/reveal?')) { posted.push(u); return json(201, { held: true, fresh: true }); }
    return json(404, {});
  };
  let t = Date.now();
  const said = await revealWhenCertified({ roundIdHex, entryIdHex: mine, move: 1, salt: new Uint8Array(32), nodes, committee: null, verify: null,
    entryCloseMs: t - 1000, fetcher, now: () => t, sleep: async (ms) => { t += ms; } });
  console.log('  MEASURED revealWhenCertified: ' + JSON.stringify({ void: !!said.void, notCertified: !!said.notCertified, why: said.why || null, reveals_posted: posted.length }));
  assert.ok(!said.void, 'six seats say no lock set is required: one seat\'s unsigned "required" must not make the page give up as VOID (' + said.why + ')');
  assert.ok(posted.length >= 6, 'the reveal is posted to the seats');
});
