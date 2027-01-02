// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8445: the refusal of a forwarded AUDIT is a log line, whatever its body does; a rejection nobody catches ends the node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { sevenSignerNodes, opts, wait, WINDOW_MS } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { CLOCK } from './block-clock.js';
import { assumeAssigned } from './assignment.js';
import { seatBox } from './seat-box.js';
import { HOSTED } from './plugins/hosted.js';
import { AUDITOR_VERSION } from '../../arena-protocol/src/constants.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';

async function run(badSeatAnswer, check) {
  const rejected = [];
  const onRej = (e) => rejected.push(String((e && e.message) || e));
  process.on('unhandledRejection', onRej);
  const bad = createServer((req, res) => { req.resume(); req.on('end', () => badSeatAnswer(req, res)); });
  await new Promise((r) => bad.listen(0, '127.0.0.1', r));
  const box = { key: null };
  const setFor = () => (box.key ? { eligible: new Map([[box.key, 1n]]), total: 1n } : null);
  // only the honest seat under test hands its kept AUDIT to the dishonest seat
  const seatAudit = { everyMs: 0, h2hEveryMs: 0, setFor, seatsFor: () => [`http://127.0.0.1:${bad.address().port}`] };
  const w = await sevenSignerNodes(WINDOW_MS, undefined, { endMs: testNow() + 4000, storedBeforeTheRule: true, round: { protocolVersion: AUDITOR_VERSION },
    serveOpts: { audit: seatAudit } });
  const auditor = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, stakeLocks: w.slot.port, chainFor: w.slot.chainFor,
    randomnessFor: w.slot.randomnessFor, claimKeyFor: () => new Uint8Array(33).fill(2), audit: { everyMs: 0, h2hEveryMs: 0, setFor } });
  auditor.round.chainView = CLOCK.chainView();
  box.key = toHex(auditor.round.pubkey);
  auditor.round.open(w.contract);
  assumeAssigned(auditor.round, w.rid, w.contract.nodes);
  const boxes = await Promise.all(w.others.slice(0, 3).map((secret) => seatBox(w.holder.port, { secret })));
  auditor.verifier.peers = [`http://127.0.0.1:${w.holder.port}`, ...boxes.map((b) => b.at)];
  try {
    w.sign('agrees', () => ({}));
    w.sign('dissents', () => ({}));
    skipTo(Number(windowsOf(w.contract).openMs) + 1000);
    await auditor.auditor.pass();
    await check(rejected);
  } finally {
    await auditor.close(); await Promise.all(boxes.map((b) => b.close())); await w.close();
    bad.closeAllConnections(); await new Promise((r) => bad.close(r));
    process.off('unhandledRejection', onRej);
  }
}

test('#8445 a refusal of the forwarded AUDIT that breaks off leaves no unhandled rejection in the honest seat', { timeout: 120000 }, async () => {
  let asked = 0;
  await run((req, res) => { asked++; res.writeHead(409, { 'content-length': '1000' }); res.write('no'); setTimeout(() => res.socket.destroy(), 100); },
    async (rejected) => {
      for (let i = 0; i < 100 && !asked; i++) await wait(50);
      assert.ok(asked >= 1, 'the honest seat forwarded the AUDIT to the dishonest seat');
      await wait(1000);
      console.log('  UNHANDLED:', JSON.stringify(rejected));
      assert.deepEqual(rejected, [], 'an unhandled rejection ends the daemon');
    });
});

test('#8445 a refusal of the forwarded AUDIT past the answer cap leaves no unhandled rejection in the honest seat', { timeout: 120000 }, async () => {
  let done = false;
  await run((req, res) => {
    res.writeHead(409);
    res.on('close', () => { done = true; });
    res.end(Buffer.alloc(9 * 1048576, 0x61));
  }, async (rejected) => {
    for (let i = 0; i < 200 && !done; i++) await wait(50);
    await wait(1000);
    console.log('  UNHANDLED:', JSON.stringify(rejected));
    assert.deepEqual(rejected, [], 'an unhandled rejection ends the daemon');
  });
});

test('#8445 both forwarders read a refusal bounded and caught', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  for (const what of ['AUDIT', 'H2H_AUDIT']) assert.ok(src.includes('refused the forwarded ' + what + ": ${r.status} ${(await textUpTo(r, 4096).catch(() =>"), what);
});
