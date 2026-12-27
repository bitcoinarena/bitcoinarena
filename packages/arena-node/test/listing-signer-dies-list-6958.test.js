// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LISTING'S SIGNER DIES AND THE ASKERS ASK FOR THE LIST UNDER ONE SIGNATURE (kanban #6958, #6940): listing-signer-dies-6958.test.js has today's form. An asker gets today's
// form or an empty list, never one left waiting; an answer with no window is neither signed nor kept; and a signer that dies at a list's signature is not started for each ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// an ask took at most 1.2 s of processor time (measured 2026-12-27); a wait that spins takes the whole pause (kanban #7750)
const BUSY_MS = 3000;

const seat = async (...how) => {
  const p = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL('./listing-signer-dies-child.mjs', import.meta.url)), ...how], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((r) => p.on('close', r)), said = /^OUT (.*)$/m.exec(out);
  assert.ok(said && code === 0, `the seat's process ended with ${code}: ${err.slice(-700)}`);
  console.log('  FACTS:', said[1]); return JSON.parse(said[1]);
};

test('#6958 #6940 form=2: the signer ends with several rows in hand: the seat lives, the next asker gets them, signed, and no empty list is signed', { timeout: 110000 }, async () => {
  const got = await seat('form2');
  assert.equal(got.ended.length, 2, 'the signer was ended twice'); assert.deepEqual(got.atDeath, [200, 0]);
  assert.equal(got.next[0], 200); assert.ok(got.next[1] > 1); assert.equal(got.next[2], true, 'signed');
  assert.deepEqual(got.changed, [200, 5, true]); assert.equal(got.signers, 3); assert.ok(got.lists >= 1, 'the new form was served');
});

test('#6958 #6940 form=2: with no window, a signer that dies each time: each asker gets today\'s empty answer, no list is signed, and the empty answer is not kept', { timeout: 110000 }, async () => {
  const got = await seat('always', 'form2');
  assert.equal(got.ok, got.asks); assert.equal(got.signed, 0); assert.ok(got.slowest < 5000, `an asker waited ${got.slowest} ms`);
  assert.ok(got.busiest < BUSY_MS, `the seat used ${got.busiest} ms of processor time while an asker waited`);
  assert.ok(got.workers >= 2 && got.workers <= 5, `${got.workers} signers in 13 s`);
  assert.ok(got.back[0] > 1 && got.back[1] && got.back[2] <= 18000, `back after ${got.back[2]} ms`);
});

test('#6958 #6940 the signer dies each time at a list\'s signature: today\'s signed rows at once, a few signers only, and the list comes again', { timeout: 110000 }, async () => {
  const got = await seat('lists');
  assert.ok(got.first > 1); assert.equal(got.ok, got.asks, 'each asker gets today\'s form with its rows signed'); assert.equal(got.signed, 0);
  assert.ok(got.slowest < 5000, `an asker waited ${got.slowest} ms`);
  assert.ok(got.busiest < BUSY_MS, `the seat used ${got.busiest} ms of processor time while an asker waited`);
  assert.ok(got.ends >= 1 && got.workers <= 5, `${got.workers} signers in 13 s, ${got.ends} of them ended`);
  assert.ok(got.back[0] && got.back[1] && got.back[2] <= 18000, `the list back after ${got.back[2]} ms`);
});
