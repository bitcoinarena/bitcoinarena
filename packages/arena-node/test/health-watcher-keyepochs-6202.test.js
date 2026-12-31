// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6202 (ruling 22024): a table's next key epoch has the number and start the clock gives. The health watcher says a seat whose clock is over
// 10 s off, and the day three quarters of the numbers are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { config, assess, alertsDue, gather, realIo } from '../tools/health-watcher.mjs';
import { clockOff, keyEpochConfig } from '../tools/health-watcher-keyepochs.mjs';

const NOW = Date.UTC(2026, 11, 29, 11, 30, 0), A = 'http://a:1', B = 'http://b:1';
const CFG = config({ HW_STATE: '/nonexistent/hw.json', HW_MEM_HOSTS: '' }, []);
const facts = (offs, nowMs = NOW) => ({ nowMs, load: [1, 1, 1], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null, hostMem: null,
  seats: offs.map((offMs, i) => ({ base: [A, B][i], machine: 'mac', ok: true, key: 'k', offMs })) });
const ours = (r) => r.problems.filter((p) => /^(seat-clock|key-epochs)/.test(p.key));

test('#6202 how far a clock is off: the way there and back and the header\'s whole second are no error', () => {
  const s = Math.floor(NOW / 1000) * 1000;
  assert.equal(clockOff({ dateMs: s, sentMs: s + 300, gotMs: s + 900 }), 0);
  assert.equal(clockOff({ dateMs: s, sentMs: s - 7000, gotMs: s + 900 }), 0, 'a slow answer');
  assert.equal(clockOff({ dateMs: s + 12000, sentMs: s - 400, gotMs: s }), 12000);
  assert.equal(clockOff({ dateMs: s - 13000, sentMs: s, gotMs: s + 50 }), -12000);
  assert.equal(clockOff({ dateMs: NaN, sentMs: s, gotMs: s }), null);
});

test('#6202 a seat whose clock is over 10 s off is said once it was seen as often as every alert needs; 10 s and an unread one are not', () => {
  let st = {}, r;
  for (let i = 0; i < CFG.confirm; i++) { r = assess(facts([12000, -10000], NOW + i * 180000), st, CFG); st = r.state; assert.equal(ours(r)[0].alert, i + 1 >= CFG.confirm); }
  assert.deepEqual(ours(r).map((p) => p.key), [`seat-clock:${A}`]);
  assert.ok(alertsDue(r.problems, st, CFG, NOW).some((a) => a.key === `seat-clock:${A}` && /#6202 .*its clock is 12 s ahead/.test(a.text)));
  assert.match(ours(assess(facts([null, -11000]), {}, CFG))[0].title, /11 s behind/);
  assert.deepEqual(ours(assess(facts([null, 0]), {}, CFG)), []);
  assert.deepEqual(ours(assess(facts([99000]), {}, config({ HW_STATE: '/nonexistent/hw.json', HW_MEM_HOSTS: '', HW_CLOCK_MAX_S: '0' }, []))), []);
});

test('#6202 three quarters of the numbers used: said, and not the day before', () => {
  assert.equal(keyEpochConfig({}).used, 0.75);
  const first = Date.UTC(2029, 10, 19), at = (d) => ours(assess(facts([0], first + d * 86400000), {}, CFG));
  const day = [...Array(60).keys()].map((d) => d - 30).find((d) => at(d).length);
  assert.ok(day !== undefined, 'about three quarters of 46 months on'); assert.deepEqual(at(day - 1), []);
  assert.match(at(day)[0].title, /75 % of the numbers .* of 65535/); assert.match(at(day)[0].lines[0], /2030-11-0/); assert.equal(at(day)[0].alert, true);
});

test('#6202 the watcher\'s own read takes a seat\'s clock from its answer', async () => {
  const srv = createServer((q, a) => { a.setHeader('date', new Date(Date.now() - 60000).toUTCString()); a.end(Buffer.alloc(32, 7)); });
  await new Promise((done) => srv.listen(0, '127.0.0.1', done));
  try {
    const got = await realIo(CFG).identity(`http://127.0.0.1:${srv.address().port}`);
    assert.equal(got.ok, true); assert.equal(got.key, '07'.repeat(32)); assert.ok(got.offMs <= -58000 && got.offMs > -62000, String(got.offMs));
  } finally { srv.close(); }
});
