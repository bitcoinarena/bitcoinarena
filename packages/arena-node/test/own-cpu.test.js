// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #7736: own-cpu.js counts the work it is given, also behind an await, a timer and an answer from the network, and nobody else's
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ownCpu } from './own-cpu.js';

// the thread's processor clock moves only when work is done here, so what is counted is exact on any machine
let done = 0;
const work = (units) => { done += units; };
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

test('work behind an await, a timer and a fetch is counted; what others do meanwhile is not', async (t) => {
  t.mock.method(process, 'threadCpuUsage', () => ({ user: done * 1000, system: 0 }));
  const server = createServer((q, a) => { work(200); a.end('{}'); }).listen(0, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  const cpu = ownCpu();
  try {
    const others = setInterval(() => work(50), 10);
    await cpu.run(async () => {
      work(20); await null; work(20); await pause(100); work(20);
      await (await fetch(`http://127.0.0.1:${server.address().port}/`)).json(); work(20);
      await new Promise((ok) => setTimeout(() => { work(20); ok(); }, 20));
    });
    clearInterval(others);
    assert.ok(done >= 350, 'the server and the timer worked beside it');
    assert.equal(cpu.ms, 100, 'its own five times 20, and nothing of the others');
  } finally { cpu.stop(); server.closeAllConnections(); server.close(); }
});
