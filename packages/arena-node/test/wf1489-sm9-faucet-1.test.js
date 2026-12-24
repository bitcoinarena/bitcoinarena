// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 sm9-faucet-1 (state-machine audit, crash-restart): the faucet's request handler parses req.url with new URL() before any try, and the
// process has no uncaughtException handler. One request whose target new URL() cannot parse ("//[") throws inside the 'request' listener and kills the
// whole faucet: every grant, refill and reward claim in flight is cut between its payment and its record, and every limit kept only in memory
// (REPORTS per address and per day, ADDR_CHECKS, SHOT_UPLOADS, LN_ASKS, NODE_CHECK_ASKS) starts again from zero when the unit restarts it.
// Invariant: no request kills the faucet; an address's report limit for the day holds across the faucet's restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { FEEDBACK_PER_IP_PER_DAY, DAY_MS } from '../src/faucet.js';
import { eventId } from '../src/nostr-relay.js';
import { FEEDBACK_KIND } from '../src/feedback-store.js';
import { faucetFixture } from './faucet-fixture.js';

const FAUCET = fileURLToPath(new URL('../tools/faucet.mjs', import.meta.url));
// the program's own line that it listens; a faucet that ended first rejects
const listening = (c, port) => new Promise((ok, no) => {
  let out = '';
  c.stdout.on('data', (d) => { out += d; if (out.includes(`faucet on 127.0.0.1:${port}\n`)) ok(); });
  c.on('exit', (code, sig) => no(new Error(`the faucet ended (${code ?? sig}) before it listened`)));
});

test('#1489 sm9-faucet-1: one malformed request target kills the faucet, and its restart forgets the day\'s report limits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm9-faucet-1-'));
  writeFileSync(join(dir, 'token'), 'x');
  const chat = createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200); res.end('{}'); }); });
  await new Promise((r) => chat.listen(0, '127.0.0.1', r));
  const port = 20000 + Math.floor(Math.random() * 9000);
  const env = { ...process.env, FAUCET_PORT: String(port), FAUCET_CHAT_URL: `http://127.0.0.1:${chat.address().port}`, FAUCET_CHAT_CHANNEL: '6', FAUCET_CHAT_TOKEN_FILE: join(dir, 'token'),
    FAUCET_FEEDBACK_DB: join(dir, 'feedback.db'), FAUCET_FOUNDING_FILE: join(dir, 'founding.jsonl'), FAUCET_BOOK: join(dir, 'book.json') };
  const base = `http://127.0.0.1:${port}`;
  const start = async () => {
    const c = spawn(process.execPath, [FAUCET], { stdio: ['ignore', 'pipe', 'ignore'], env });
    c.exitedWith = null; c.on('exit', (code, sig) => { c.exitedWith = code ?? sig; });
    await listening(c, port);
    return c;
  };
  const send = async (i) => (await (await fetch(`${base}/feedback`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.7.7.7' },
    body: JSON.stringify({ text: `the lobby froze again after the second round, report ${i}` }) })).json());
  let faucet = await start(), second = null;
  try {
    const firstDay = [];
    for (let i = 0; i < FEEDBACK_PER_IP_PER_DAY + 1; i++) firstDay.push((await send(i)).ok ? 'ok' : 'refused');
    // ONE RAW REQUEST: an absolute-looking target the URL parser refuses
    await new Promise((r) => { const s = connect(port, '127.0.0.1', () => s.end('GET //[ HTTP/1.1\r\nHost: x\r\n\r\n')); s.on('close', r); s.on('error', r); s.resume(); });
    // a faucet the request killed answers nothing more
    const died = await fetch(`${base}/feedback/rewards`).then(() => false, () => true);
    // as the unit's Restart= would: the same faucet on the same files
    if (died) second = await start();
    const after = died ? await send(999) : { ok: false, why: 'not restarted' };
    const facts = { limit: FEEDBACK_PER_IP_PER_DAY, keptBefore: firstDay.filter((x) => x === 'ok').length, lastBefore: firstDay.at(-1), died, exit: faucet.exitedWith,
      afterRestart: after.ok ? 'taken' : after.why };
    console.log('  FACTS sm9-faucet-1:', JSON.stringify(facts));
    assert.equal(died, false, 'a single request with the target "//[" killed the faucet process');
    assert.notEqual(after.ok, true, 'after the restart the same address had its whole day\'s report budget again');
  } finally {
    faucet.kill(); if (second) second.kill(); chat.close();
  }
});

// kanban #2284: the day's report limit holds across any restart of the faucet (a deploy, the unit's Restart=), not only one the request above caused
test('#2284: an address that sent its day\'s reports is still refused after the faucet restarts on the same files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm9-faucet-1b-'));
  const other = mkdtempSync(join(tmpdir(), 'wf1489-sm9-faucet-1c-'));
  writeFileSync(join(dir, 'token'), 'x');
  const chat = createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200); res.end('{}'); }); });
  await new Promise((r) => chat.listen(0, '127.0.0.1', r));
  const env = (d) => ({ FAUCET_CHAT_URL: `http://127.0.0.1:${chat.address().port}`, FAUCET_CHAT_CHANNEL: '6', FAUCET_CHAT_TOKEN_FILE: join(dir, 'token'), FAUCET_FEEDBACK_DB: join(d, 'feedback.db') });
  const faucet = await faucetFixture(dir, env(dir)), second = await faucetFixture(other, env(other));
  const send = async (i, ip = '10.7.7.7', at = faucet) => (await (await fetch(`${at.url}/feedback`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ text: `the lobby froze again after the second round, report ${i}` }) })).json());
  const post = async (body) => (await (await fetch(`${faucet.url}/feedback`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.7.7.7' }, body: JSON.stringify(body) })).json());
  const secret = new Uint8Array(32).fill(5);
  const event = { pubkey: Buffer.from(schnorr.getPublicKey(secret)).toString('hex'), created_at: Math.floor(Date.now() / 1000), kind: FEEDBACK_KIND, tags: [['t', 'bug']],
    content: JSON.stringify({ happened: 'the lobby froze again after the second round, a signed report' }) };
  event.id = eventId(event); event.sig = Buffer.from(schnorr.sign(Buffer.from(event.id, 'hex'), secret)).toString('hex');
  try {
    for (let i = 0; i < FEEDBACK_PER_IP_PER_DAY; i++) assert.equal((await send(i)).ok, true, `report ${i} taken`);
    // kanban #7570: a second faucet in this process counts for itself
    assert.equal((await send(998, '10.7.7.7', second)).ok, true, 'another faucet, on other files, has its own day');
    await faucet.restart();
    const again = await send(999), others = await send(1000, '10.8.8.8');
    console.log('  FACTS #2284 restart:', JSON.stringify({ again, other: others.ok }));
    assert.notEqual(again.ok, true, 'after the restart the same address had its whole day\'s report budget again');
    assert.equal(others.ok, true, 'another address is still taken');
    // kanban #7580: a report is counted on the faucet's own day. Each is sent with a day in its body and then without one; neither is taken
    for (const report of [{ text: 'the lobby froze again after the second round, one more' }, { event }]) {
      const kind = report.event ? 'signed' : 'unsigned';
      assert.equal((await post({ ...report, nowMs: 0 })).ok, false, `${kind}, with a day in the body`);
      assert.equal((await post(report)).ok, false, `${kind}, without it`);
    }
    // kanban #7570: the limits follow the clock the faucet was given - a day later the address has one day's reports again, and no more
    faucet.advance(DAY_MS);
    const nextDay = [];
    for (let i = 0; i < FEEDBACK_PER_IP_PER_DAY + 1; i++) nextDay.push((await send(2000 + i)).ok);
    assert.deepEqual(nextDay, [...Array(FEEDBACK_PER_IP_PER_DAY).fill(true), false]);
  } finally {
    faucet.close(); second.close(); chat.close();
  }
});

// kanban #7570: the file starts the faucet only when run as a program
test('importing tools/faucet.mjs starts nothing', async () => {
  const code = `const m = await import(${JSON.stringify(new URL('../tools/faucet.mjs', import.meta.url).href)}); console.log(typeof m.openFaucet);`;
  // a faucet started by the import would print that it listens, and its server would hold the process until the timeout
  const out = await new Promise((ok, no) => execFile(process.execPath, ['--input-type=module', '-e', code],
    { env: { ...process.env, FAUCET_PORT: '0' }, timeout: 30000 }, (e, stdout) => (e ? no(e) : ok(stdout))));
  assert.equal(out, 'function\n');
});
