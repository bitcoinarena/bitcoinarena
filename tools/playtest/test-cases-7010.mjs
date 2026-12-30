// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// TWO BAD MOMENTS OF A NEXT BLOCK RUN (kanban #7010): what makes them red, and that the relay really cuts.
import test from 'node:test'; import assert from 'node:assert/strict'; import net from 'node:net';
import { lateProblems, cutProblems, saysLate, steerRun } from './steer.mjs';
import { startLine } from './line.mjs';

test('#7010 late: driven for nothing and not told is red; told, or a start the seats took, is not', () => {
  assert.match(lateProblems({ heldMs: 9000, drove: 4920, outcome: 'FORFEIT', told: null }).join(), /drove 4920 ticks/);
  assert.match(lateProblems({ heldMs: 9000, drove: 0, outcome: null, told: null }).join(), /nothing told him/);
  assert.deepEqual(lateProblems({ heldMs: 9000, drove: 0, outcome: 'FORFEIT', told: 'not opened in time' }), []);
  assert.deepEqual(lateProblems({ heldMs: 9000, drove: 4000, outcome: 'FAILED', told: null }), []);
  assert.match(lateProblems({ heldMs: 0, drove: 4920, outcome: 'FAILED', told: null }).join(), /not reached/);
  assert.ok(saysLate('Your game was not opened in time Its last moment to start is over.')); assert.equal(saysLate('round starts in 0:12'), null);
});
test('#7010 cut: delivered on the screen and signed lost is red; a run that never came to the door proves nothing', () => {
  const steer = { end: 'DELIVERED', screenScore: 5 }, cuts = [{}], got = (o) => ({ ok: true, final: true, outcome: 'DELIVERED', score: '5', ...o });
  assert.deepEqual(cutProblems({ steer, cuts, got: got() }), []);
  assert.match(cutProblems({ steer, cuts, got: got({ outcome: 'FAILED', score: '0' }) }).join(), /winner loses/);
  assert.match(cutProblems({ steer, cuts, got: null }).join(), /no final result/);
  assert.match(cutProblems({ steer: { end: 'WRECKED' }, cuts: [], got: got() }).join(), /not reached/);
});
test('#7010 the cut is asked for once, before the core ends the run', async () => {
  const w = { x: 100, z: 0, heading: 90, hp: 100, cargo: 9, score: 0, state: 0, tick: 1, w: 390, h: 844 }; let n = 0, at = null;
  const f = { locator: () => ({ boundingBox: async () => null, focus: async () => {} }), evaluate: async () => { w.tick++; w.x += 1.5; if (w.x > 169) { w.state = 1; w.score = 7; } return { ...w }; } };
  const r = await steerRun({ pg: { mouse: {}, keyboard: { down: async () => {}, up: async () => {} } }, f, log: () => {}, limitMs: 5000, everyMs: 1, onDoor: () => { n++; at = w.state; } });
  assert.equal(r.end, 'DELIVERED'); assert.equal(n, 1); assert.equal(at, 0);
});
for (const mode of ['torn', 'silent']) test(`#7010 the relay carries, cuts (${mode}) and carries again`, async () => {
  const echo = net.createServer((s) => { s.on('error', () => {}); s.pipe(s); }); await new Promise((ok) => echo.listen(0, '127.0.0.1', ok));
  const line = await startLine(), open = () => new Promise((ok, no) => { const u = new URL(line.url), s = net.connect(Number(u.port), u.hostname); s.on('error', no); s.on('close', () => no(new Error('closed')));
    s.once('data', () => ok(s)); s.write(`CONNECT 127.0.0.1:${echo.address().port} HTTP/1.1\r\nHost: x\r\n\r\n`); });
  const says = (s) => Promise.race([new Promise((ok) => { s.once('data', (d) => ok(String(d))); s.write('hello'); }), new Promise((ok) => setTimeout(() => ok(null), 100))]);
  const a = await open(); assert.equal(await says(a), 'hello');
  line.cut(300, mode); assert.equal(await says(a), null, 'nothing comes through'); await assert.rejects(open(), 'no new connection');
  await new Promise((r) => setTimeout(r, 350)); assert.equal(a.closed || a.destroyed, true, 'the old one is broken'); const c = await open(); assert.equal(await says(c), 'hello');
  c.destroy(); await line.close(); echo.close();
});
