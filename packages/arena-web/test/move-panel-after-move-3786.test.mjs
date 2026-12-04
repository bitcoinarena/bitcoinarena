// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE MOVE WINDOW AFTER A MOVE (kanban #3786, feedback #521): its From kept '3,000 sats' - the federations it was opened with - while the fee line,
// read again, said 2,900. The page's onMoved now answers the federations as the balance reads them after the move; the window shows those.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MovePanel } from '../dist/test/move.mjs';

const A = 'aa'.repeat(32), B = 'bb'.repeat(32);
const panel = (props) => { const p = new MovePanel(props); p.setState = (u) => Object.assign(p.state, typeof u === 'function' ? u(p.state) : u); return p; };
const html = (p) => renderToStaticMarkup(React.createElement(React.Fragment, null, p.render()));

test('#3786: after a move, From says what the federation holds now, the same balance the fee line reads', async () => {
  let held = { [A]: 3000000n, [B]: 0n };
  const fedsOf = () => [{ id: A, label: 'Federation aaaaaaaa', sats: Number(held[A] / 1000n), from: held[A] > 0n, to: true },
    { id: B, label: 'Federation bbbbbbbb', sats: Number(held[B] / 1000n), from: held[B] > 0n, to: true }];
  const p = panel({ feds: fedsOf(), canOf: async (id) => held[id],
    move: async ({ amountMsat }) => { held = { [A]: held[A] - amountMsat, [B]: held[B] + amountMsat }; return { ok: true, movedMsat: amountMsat, feeMsat: 0n }; },
    onMoved: async () => fedsOf() });
  await p.read(A);
  p.set({ amount: '100', edited: true });
  await p.go();
  await new Promise((r) => setTimeout(r, 10));
  const h = html(p);
  assert.match(h, /All it can send after the fees: 2,900 sat\./);
  assert.match(h, /<option value="a{64}"[^>]*>Federation aaaaaaaa · 2,900 sat<\/option>/, 'From still says the federations it was opened with');
  assert.match(h, /<option value="b{64}"[^>]*>Federation bbbbbbbb · 100 sat<\/option>/);
  assert.match(p.state.status.words, /^Moved 100 sat from federation aaaaaaaa to federation bbbbbbbb\.$/);
});

test('#3786: a From emptied by the move gives way to the fullest federation; an onMoved that answers nothing keeps the window as it was', async () => {
  let held = { [A]: 3000000n, [B]: 500000n };
  const fedsOf = () => [{ id: A, label: 'Federation aaaaaaaa', sats: Number(held[A] / 1000n), from: held[A] > 0n, to: true },
    { id: B, label: 'Federation bbbbbbbb', sats: Number(held[B] / 1000n), from: held[B] > 0n, to: true }];
  const p = panel({ feds: fedsOf(), canOf: async (id) => held[id],
    move: async () => { const m = held[A]; held = { [A]: 0n, [B]: held[B] + m }; return { ok: true, movedMsat: m, feeMsat: 0n }; }, onMoved: async () => fedsOf() });
  await p.read(A);
  await p.go();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(p.state.from, B);
  assert.equal(p.state.to, A);
  assert.match(html(p), /All it can send after the fees: 3,500 sat\./);
  const q = panel({ feds: fedsOf(), canOf: async (id) => held[id], move: async () => ({ ok: true, movedMsat: 1000n, feeMsat: 0n }), onMoved: () => undefined });
  await q.read(B); q.set({ amount: '1', edited: true }); await q.go();
  assert.equal(q.state.feds, null);
  assert.equal(q.state.from, B);
});
