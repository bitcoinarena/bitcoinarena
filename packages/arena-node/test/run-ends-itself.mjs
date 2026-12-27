// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CHILD PROCESS THAT ENDS ITSELF WHEN IT HANGS (kanban #7750), loaded into it with --import. The machine's clock cannot tell a hang from a slow machine; the processor time of
// the process and of those it started (a replay runs in one) can: more than RUN_CPU_MS of it is a loop, and less than STANDS_CPU_MS of it in STANDS_MS is a wait nobody ends.
// From a thread, for the main one may be blocked.
import { Worker } from 'node:worker_threads';

const RUN_CPU_MS = 60000, STANDS_MS = 60000, STANDS_CPU_MS = 300;
new Worker(`
  const { writeSync } = require('node:fs'), { execFileSync } = require('node:child_process');
  const ms = (time) => time.split(/[-:]/).reduce((sum, x) => sum * 60 + Number(x), 0) * 1000;
  const used = () => {
    const own = process.cpuUsage(), rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,time='], { encoding: 'utf8' }).trim().split('\\n').map((l) => l.trim().split(/\\s+/));
    const below = (pid) => rows.filter((r) => r[1] === pid).reduce((sum, r) => sum + ms(r[2]) + below(r[0]), 0);
    return (own.user + own.system) / 1000 + below(String(process.pid));
  };
  const end = (why) => { writeSync(2, 'the run ended itself: ' + why + '\\n'); process.kill(process.pid, 'SIGKILL'); };
  let from = performance.now(), then = 0, work = 0;
  setInterval(() => {
    const now = used();
    if (Math.abs(now - then) >= ${STANDS_CPU_MS}) { work += Math.max(0, now - then); from = performance.now(); then = now; }   // less: a process it started has ended
    if (work > ${RUN_CPU_MS}) end('it used ' + Math.round(work) + ' ms of processor time');
    if (performance.now() - from > ${STANDS_MS}) end('it stood still for ${STANDS_MS} ms');
  }, 10000);
`, { eval: true }).unref();
