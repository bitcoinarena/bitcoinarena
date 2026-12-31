// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE MOVE WINDOW (kanban #598): From - the federations holding funds, the fullest first -, To - every other that takes deposits -, the amount
// filled with all that From can send; a move of all of it sends null (exactly all), an edited amount its msat; one over what From can send
// is refused before anything is asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MovePanel, moveAmountCheck } from '../dist/test/move.mjs';

const A = 'aa'.repeat(32), B = 'bb'.repeat(32), C = 'cc'.repeat(32);
const feds = [{ id: B, label: 'Federation bbbbbbbb', sats: 996, from: true, to: true }, { id: A, label: 'Federation aaaaaaaa', sats: 2199, from: true, to: true },
  { id: C, label: 'Federation cccccccc (draining)', sats: 0, from: false, to: false }];
const panel = (props) => { const p = new MovePanel(props); p.setState = (u) => Object.assign(p.state, typeof u === 'function' ? u(p.state) : u); return p; };
const html = (p) => renderToStaticMarkup(React.createElement(React.Fragment, null, p.render()));

test('From is the fullest federation, To another open one, the amount all From can send', async () => {
  const p = panel({ feds, canOf: async (id) => (id === A ? 2190500n : 990000n), move: async () => ({ ok: true }) });
  assert.deepEqual([p.state.from, p.state.to], [A, B]);
  await p.read(A);
  assert.equal(p.state.amount, '2190');
  const h = html(p);
  assert.match(h, /<select id="arena-mv-from"[^>]*><option value="a{64}"[^>]*>Federation aaaaaaaa · 2,199 sat<\/option><option value="b{64}">Federation bbbbbbbb · 996 sat<\/option><\/select>/);
  assert.doesNotMatch(h, /cccccccc/, 'a federation that takes no deposit is offered');
  assert.match(h, /All it can send after the fees: 2,190 sat\./);
  assert.match(h, /<button type="button" id="arena-mv-go">Move 2,190 sat<\/button>/);
});

test('all of it is moved as null (exactly all); an edited amount as its msat; too much refused before the move', async () => {
  const asked = [];
  const p = panel({ feds, canOf: async () => 2190500n, move: async (m) => { asked.push(m.amountMsat); return { ok: true, movedMsat: m.amountMsat ?? 2190500n, feeMsat: 1000n }; } });
  await p.read(A);
  await p.go();
  assert.deepEqual(asked, [null]);
  assert.match(p.state.status.words, /^Moved 2,190 sat from federation aaaaaaaa to federation bbbbbbbb \(fee 1 sat\)\.$/);
  await p.read(A); p.set({ amount: '500', edited: true }); await p.go();
  assert.deepEqual(asked, [null, 500000n]);
  await p.read(A); p.set({ amount: '3000', edited: true }); await p.go();
  assert.equal(asked.length, 2, 'a move over what it can send was asked');
  assert.match(p.state.status.words, /can send 2,190 sat after the fees/);
});

test('nothing held anywhere: says so, offers no move', () => {
  assert.match(html(panel({ feds: [{ id: A, label: 'x', sats: 0, from: false, to: true }], canOf: async () => 0n, move: async () => ({}) })), /nothing to move/);
});

test('#2959 the Move amount is checked as typed: no sign, no letters, never above what can be sent', () => {
  const can = 3000000n;   // 3,000 sat
  assert.deepEqual(moveAmountCheck('-1', can), { ok: false, words: 'Enter a whole number of sat (digits only).' });
  assert.deepEqual(moveAmountCheck('abc', can), { ok: false, words: 'Enter a whole number of sat (digits only).' });
  assert.deepEqual(moveAmountCheck('', can), { ok: false, words: '' });
  assert.deepEqual(moveAmountCheck('0', can), { ok: false, words: 'A move is more than 0 sat.' });
  assert.deepEqual(moveAmountCheck('999999', can), { ok: false, words: 'At most 3,000 sat can be sent after the fees.' });
  assert.deepEqual(moveAmountCheck('3,000', can), { ok: true, sat: 3000, words: '' });
  assert.deepEqual(moveAmountCheck('1200', null), { ok: true, sat: 1200, words: '' });
});

test('no other federation takes money: To is empty, one line says so, no move (kanban #8045)', () => {
  const p = panel({ feds: [{ id: A, label: 'x', sats: 500, from: true, to: false }, { id: B, label: 'y', sats: 0, from: false, to: false }], canOf: async () => 0n, move: async () => ({}) });
  assert.equal(p.state.to, '');
  assert.match(html(p), /<div class="mv-status bad" id="arena-mv-none">No other federation takes money now\. You can withdraw it instead\.<\/div>/);
  assert.doesNotMatch(html(panel({ feds, canOf: async () => 0n, move: async () => ({}) })), /arena-mv-none/);
});

test('opened from the wallet line: From is that federation when it can be moved out of, else the fullest (kanban #8045)', () => {
  const p = (from) => panel({ feds, from, canOf: async () => 0n, move: async () => ({}) }).state;
  assert.deepEqual([p(B).from, p(B).to], [B, A]);
  assert.equal(p(C).from, A);
  assert.equal(p(undefined).from, A);
});

test('#8045 an unlisted target is offered and not filled in: "Choose a federation", the button off until one is picked', async () => {
  const own = { id: C, label: 'Federation cccccccc (confirmed by you, not listed)', sats: 0, from: false, to: true, listed: false };
  const p = panel({ feds: [{ id: A, label: 'x', sats: 500, from: true, to: false }, own], canOf: async () => 400000n, move: async () => ({ ok: true }) });
  assert.equal(p.state.to, '');
  await p.read(A);
  const h = html(p);
  assert.match(h, /<select id="arena-mv-to"[^>]*><option value="" selected="">Choose a federation<\/option><option value="c{64}">/);
  assert.match(h, /<button type="button" id="arena-mv-go" disabled="">/);
  p.pickFrom(A);
  assert.equal(p.state.to, '', 'picking From fills an unlisted one in');
  await p.read(A); p.set({ to: C });
  assert.match(html(p), /<button type="button" id="arena-mv-go">Move 400 sat<\/button>/);
});

test('#8045 a listed target stands before nothing changes: it is filled in, an unlisted one first in the list is not', () => {
  const p = panel({ feds: [{ id: C, label: 'c', sats: 0, from: false, to: true, listed: false }, { id: B, label: 'b', sats: 0, from: false, to: true, listed: true },
    { id: A, label: 'a', sats: 500, from: true, to: false }], canOf: async () => 0n, move: async () => ({}) });
  assert.equal(p.state.to, B);
});

const HALT = 'is halted: nothing can leave it now';

test('#8045 none can send: each that holds sats is named with why, in place of "No federation holds funds"', () => {
  const p = panel({ feds: [{ id: A, label: 'a', sats: 500, from: false, to: false, why: HALT }, { id: B, label: 'b', sats: 0, from: false, to: true }], canOf: async () => 0n, move: async () => ({}) });
  const h = html(p);
  assert.match(h, /Federation aaaaaaaa is halted: nothing can leave it now\./);
  assert.doesNotMatch(h, /No federation holds funds|bbbbbbbb/);
  assert.match(html(panel({ feds: [{ id: B, label: 'b', sats: 0, from: false, to: true }], canOf: async () => 0n, move: async () => ({}) })), /No federation holds funds of this wallet yet/);
});

test('#8045 one that cannot send is a line under the choice, and no source in it', () => {
  const p = panel({ feds: [...feds, { id: 'ee'.repeat(32), label: 'e', sats: 500, from: false, to: false, why: HALT }], canOf: async () => 0n, move: async () => ({}) });
  const h = html(p);
  assert.match(h, /<\/select><\/label>.*Federation eeeeeeee is halted: nothing can leave it now\./);
  assert.doesNotMatch(h, /<option value="e{64}"/);
});

test('#8045 the window opened for one that cannot send says so first, and still offers the others', () => {
  const E = 'ee'.repeat(32), F = 'ff'.repeat(32);
  const stuck = (id) => ({ id, label: 'x', sats: 500, from: false, to: false, why: HALT });
  const p = panel({ feds: [...feds, stuck(F), stuck(E)], from: E, canOf: async () => 0n, move: async () => ({}) });
  const h = html(p);
  assert.match(h, /^<div class="mv-panel"><div class="mv-status bad mv-stuck">Federation eeeeeeee is halted: nothing can leave it now\.<\/div><label/);
  assert.equal(h.split('Federation eeeeeeee is halted').length, 2, 'said twice');
  assert.match(h, /Federation ffffffff is halted/);
  assert.equal(p.state.from, A);
  assert.match(html(panel({ feds: [stuck(F), stuck(E)], from: E, canOf: async () => 0n, move: async () => ({}) })), /^<div class="mv-panel"><div[^>]*>Federation eeeeeeee .*Federation ffffffff /);
});
