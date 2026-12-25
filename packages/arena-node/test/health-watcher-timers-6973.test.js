// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #6973: timed jobs of our own stayed failed for days and nobody was told. The health watcher reads the units of the user's live
// timers and says one whose last three runs failed, with the last thing its log said, without keys or tokens. It starts and stops nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, assess, alertsDue, markAlerted, gather } from '../tools/health-watcher.mjs';
import { timersConfig, redact, lastSaid, runHistory, lastRunLines, readTimerJobs } from '../tools/health-watcher-timers.mjs';

const NOW = Date.UTC(2026, 11, 23, 13, 30, 0);
const MIN = 60000;
const ENV = { HW_STATE: '/nonexistent/hw.json', HW_MEM_HOSTS: '', HW_TIMERS_SKIP: 'noisy.service' };
const CFG = config(ENV, []);
const job = (unit, runs, { at = NOW, run = `run ${runs}`, sawOk = true } = {}) => ({ unit, state: 'failed', run, history: { runs, sinceMs: at - runs * 10 * MIN, sawOk }, line: 'boom' });
const facts = (timerJobs, nowMs = NOW) => ({ nowMs, load: [1, 1, 1], seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null, timerJobs });
const timers = (r) => r.problems.filter((p) => p.key.startsWith('timer'));
// the sample facts have no /duty, so the watcher's own duty-unread alerts too: only the timers' keys are compared
function watch() {
  let st = {};
  return (jobs, at) => {
    const r = assess(facts(jobs, at), st, CFG); st = r.state;
    const due = alertsDue(r.problems, st, CFG, at);
    for (const a of due) markAlerted(st, a, r.problems, at);
    return due.filter((a) => a.key.startsWith('timer')).map((a) => `${a.kind} ${a.key}`);
  };
}

test('#6973 config: on unless said, units left out with or without their ending', () => {
  assert.deepEqual(timersConfig({}), { on: true, skip: [], runs: 3 });
  assert.deepEqual(timersConfig({ HW_TIMERS_SKIP: 'a.service, b.timer c' }).skip, ['a', 'b', 'c']);
  assert.equal(timersConfig({ HW_TIMERS_CHECK: '0' }).on, false);
});

test('#6973 two failed runs are not said; three are, at once, with since when and the log line', () => {
  assert.deepEqual(timers(assess(facts([job('x', 2)]), {}, CFG)).map((p) => [p.key, p.alert]), [['timer-job:x', false]]);
  const r = assess(facts([job('x', 3)]), {}, CFG);
  assert.deepEqual(timers(r).map((p) => [p.key, p.alert, p.title, p.lines]), [['timer-job:x', true, 'timed job x failed 3 runs in a row, since 12-23 13:00 UTC', ['log: boom']]]);
  assert.ok(alertsDue(r.problems, r.state, CFG, NOW).some((a) => a.key === 'timer-job:x' && /#6973 .*PROBLEM: timed job x failed/.test(a.text)));
});

test('#6973 while it runs again the alert is held; two passes after a good run it is resolved', () => {
  const pass = watch();
  assert.deepEqual(pass([job('x', 3)], NOW), ['new timer-job:x']);
  assert.deepEqual(pass([{ unit: 'x', state: 'running' }], NOW + 3 * MIN), []);
  assert.deepEqual(pass([{ unit: 'x', state: 'running' }], NOW + 6 * MIN), []);
  assert.deepEqual(pass([{ unit: 'x', state: 'ok' }], NOW + 9 * MIN), []);
  assert.deepEqual(pass([{ unit: 'x', state: 'ok' }], NOW + 12 * MIN), ['resolved timer-job:x']);
});

test('#6973 a journal too short for a slow timer: the failed runs the watcher saw count', () => {
  let st = {}, last;
  for (const [i, run] of ['r1', 'r2', 'r2', 'r3'].entries()) {
    const at = NOW + i * 3 * MIN;
    last = assess(facts([job('x', 1, { at, run, sawOk: false })], at), st, CFG); st = last.state;
    assert.equal(timers(last)[0].alert, i === 3, `pass ${i}`);
  }
  assert.equal(timers(last)[0].title, 'timed job x failed 3+ runs in a row, since at least 12-23 13:20 UTC');
});

test('#6973 a unit left out is never said; systemd not answering is UNKNOWN and resolves nothing', () => {
  assert.deepEqual(timers(assess(facts([job('noisy', 9)]), {}, CFG)), []);
  const pass = watch(), deaf = { error: 'systemctl --user: no bus' };
  assert.deepEqual(pass([job('x', 3)], NOW), ['new timer-job:x']);
  assert.deepEqual(pass(deaf, NOW + 3 * MIN), []);
  assert.deepEqual(pass(deaf, NOW + 6 * MIN), ['new timers-unread']);
  assert.deepEqual(pass(deaf, NOW + 9 * MIN), []);
});

test('#6973 history: failures in a row since the last good run, from systemd\'s lines only', () => {
  const at = (s, msg, from = 'systemd[9]') => `${s}.000000 h ${from}: ${msg}`;
  const failed = 'x.service: Failed with result \'exit-code\'.';
  const text = [at(100, failed), at(200, 'Finished Some job.'), at(300, failed), at(400, failed), at(450, 'Failed with result x', 'node[3]'), at(500, failed)].join('\n');
  assert.deepEqual(runHistory(text), { runs: 3, sinceMs: 300000, sawOk: true });
  assert.deepEqual(runHistory([at(300, failed), at(400, failed)].join('\n')), { runs: 2, sinceMs: 300000, sawOk: false });
  assert.deepEqual(runHistory([at(300, failed), at(400, 'x.service: Deactivated successfully.')].join('\n')), { runs: 0, sinceMs: null, sawOk: true });
  assert.deepEqual(lastRunLines([at(1, 'old error: before', 'node[1]'), at(2, 'Starting Some job...'), at(3, 'now', 'node[2]'), at(4, failed)].join('\n')), ['now']);
});

test('#6973 the log line: what went wrong, not a crash\'s trailer', () => {
  assert.equal(lastSaid(['Error: Command failed: cli', '    at x (y)', '  stderr: \'error: Could not connect\' +', '  pid: 5,', '     101, 110,', '}', '', 'Node.js v24.22.3']),
    'stderr: \'error: Could not connect\' +');
  assert.equal(lastSaid(['all good', '}']), 'all good');
  assert.equal(lastSaid([]), '');
});

test('#6973 nothing that looks like a key or token is kept, and the line is cut', () => {
  assert.equal(redact('token=abc123def456'), 'token <hidden>');
  assert.equal(redact('Authorization: Bearer abc.def'), 'Authorization <hidden>');
  assert.equal(redact('could not open https://user:pw12@host.example/x'), 'could not open https://<hidden>@host.example/x');
  assert.equal(redact(`entry ${'ab12'.repeat(16)} refused`), 'entry <hidden> refused');
  assert.equal(redact('id AbCdEfGhIjKlMnOpQrStUvWx'), 'id <hidden>');
  for (const plain of ['the explorer refused: 403 not the admin code', 'Could not connect to the server 127.0.0.1:8332', 'bitcoin-nodes-synced.service failed']) assert.equal(redact(plain), plain);
  assert.equal(redact('x'.repeat(300)).length, 203);
});

test('#6973 the read: live timers only, the last run\'s line from the journal or the unit\'s log file, none from a hidden folder', async () => {
  const t = (name, sub, unit = `${name}.service`, active = 'active') => `Id=${name}.timer\nUnit=${unit}\nActiveState=${active}\nSubState=${sub}`;
  const shown = [t('a', 'waiting'), t('ended', 'elapsed', 'build.service'), t('file', 'running'), t('noisy', 'waiting'), t('own', 'waiting'), t('off', 'dead', 'off.service', 'inactive')];
  const entry = (s, from, msg) => `${s}.000000 h ${from}: ${msg}`;
  const calls = [];
  const run = async (cmd, args) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    if (args.includes('list-units')) return ['a', 'ended', 'file', 'noisy', 'own', 'off'].map((x) => `${x}.timer loaded active waiting ${x}`).join('\n') + '\n';
    if (args.includes('show') && args.includes('a.timer')) return shown.join('\n\n') + '\n';
    if (args.includes('show')) return ['a', 'file', 'own'].map((x) => `Id=${x}.service\nActiveState=failed\nExecMainStartTimestamp=Wed 2026-12-23 14:27:55 CET`).join('\n\n') + '\n';
    if (args.includes('cat')) return line.endsWith('file.service') ? '[Service]\nStandardOutput=append:%h/ops/f.log\n' : line.endsWith('own.service') ? '[Service]\nStandardOutput=append:%h/.private/o.log\n' : '[Service]\n';
    if (cmd === 'tail') return 'one line\nfile says: cannot reach it\nNode.js v24.22.3\n';
    if (args.includes('_COMM=systemd')) return [1, 2, 3].map((s) => entry(s, 'systemd[9]', 'x.service: Failed with result \'exit-code\'.')).join('\n');
    return entry(3, 'run.sh[7]', 'the explorer refused: 403 not the admin code');
  };
  const jobs = await readTimerJobs(run, CFG.timers, { home: '/home/u' });
  assert.deepEqual(jobs.map((j) => [j.unit, j.state, j.history.runs, j.line]), [['a', 'failed', 3, 'the explorer refused: 403 not the admin code'],
    ['file', 'failed', 3, 'file says: cannot reach it'], ['own', 'failed', 3, '(its log file is not read)']]);
  assert.ok(!calls.some((c) => /build\.service|noisy\.service|off\.service/.test(c)), 'no unit without a live timer, none left out');
  assert.deepEqual(calls.filter((c) => c.startsWith('tail')), ['tail -n 60 /home/u/ops/f.log']);
  assert.ok(!calls.some((c) => /\b(start|stop|restart|reset-failed)\b/.test(c)), 'read only');
});

test('#6973 gather reads them each pass, not when off; a failed read is said', async () => {
  const io = { loadavg: async () => [1, 1, 1], identity: async () => ({ ok: true }), units: async () => ({}), get: async () => ({ ok: false }), minercCheck: async () => null,
    timerJobs: async () => { throw new Error('no bus'); } };
  assert.deepEqual((await gather(io, CFG, {}, NOW)).timerJobs, { error: 'no bus' });
  assert.equal((await gather(io, config({ ...ENV, HW_TIMERS_CHECK: '0' }, []), {}, NOW)).timerJobs, null);
});
