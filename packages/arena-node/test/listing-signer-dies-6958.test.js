// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LISTING'S SIGNER DIES WHILE IT SIGNS SEVERAL ROWS (kanban #6958): each row waited for its own signature in a promise of its own, and only the first one's failure was
// heard. The second's was nobody's, and that ends a Node process: the whole seat, its running rounds with it, for a listing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { listingSigner } from '../src/listing-sign.js';

// an ask took at most 1.2 s of processor time (measured 2026-12-27); a wait that spins takes the whole pause (kanban #7750)
const BUSY_MS = 3000;

const seat = async (...how) => {
  const p = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL('./listing-signer-dies-child.mjs', import.meta.url)), ...how], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((r) => p.on('close', r)), said = /^OUT (.*)$/m.exec(out);
  assert.ok(said && code === 0, `the seat's process ended with ${code}: ${err.slice(-700)}`);
  console.log('  FACTS:', said[1]); return JSON.parse(said[1]);
};

test('#6958 the signer ends with several rows in hand: the seat lives, the next asker gets them signed, and so do rows that changed', { timeout: 110000 }, async () => {
  const got = await seat();
  assert.equal(got.ended.length, 2, 'the signer was ended twice'); assert.ok(got.ended.every((n) => n > 1));
  assert.deepEqual(got.atDeath, [200, 0], 'the asker of that moment gets no unsigned row');
  assert.equal(got.next[0], 200); assert.ok(got.next[1] > 1, 'the next asker gets the rows'); assert.equal(got.next[2], true, 'signed');
  assert.deepEqual(got.changed, [200, 5, true]); assert.equal(got.signers, 3, 'a new signer after each end');
});

test('#6958 a signer that dies each time is started a few times only, no asker waits, and the rounds are back within the pause', { timeout: 110000 }, async () => {
  const got = await seat('always');
  assert.equal(got.ok, got.asks, 'each asker is answered, with no unsigned row'); assert.ok(got.slowest < 5000, `an asker waited ${got.slowest} ms`);
  assert.ok(got.busiest < BUSY_MS, `the seat used ${got.busiest} ms of processor time while an asker waited`);
  assert.ok(got.workers >= 2 && got.workers <= 5, `${got.workers} signers in 13 s`);
  assert.ok(got.back[0] > 1 && got.back[1] && got.back[2] <= 18000, `back after ${got.back[2]} ms`);
});

test('#6958 a signer that ended says so once: what is asked of the next one meanwhile is signed', async () => {
  const workers = [], post = Worker.prototype.postMessage; Worker.prototype.postMessage = function (...a) { if (!workers.includes(this)) workers.push(this); return post.apply(this, a); };
  const signer = listingSigner(new Uint8Array(32).fill(3)), m = (n) => new Uint8Array(32).fill(n);
  try {
    const dying = signer.sign([m(1), m(2)]); workers[0].emit('error', new Error('gone'));   // its exit comes after its error, as Node says them
    await assert.rejects(dying, /gone/);
    const next = signer.sign([m(3)]), gone = new Promise((r) => workers[0].once('exit', r)); next.catch(() => {}); workers[0].terminate(); await gone;
    assert.equal((await next).length, 1); assert.equal(workers.length, 2);
  } finally { Worker.prototype.postMessage = post; await signer.close(); }
});
