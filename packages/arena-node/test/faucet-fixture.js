// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAUCET IN THE TEST'S OWN PROCESS (kanban #7570): openFaucet() of tools/faucet.mjs behind a loopback server, with a clock the test moves. Its
// files go into `dir`, and openFaucet sees only the `env` given here. restart() closes it and opens it again on the same files.
// Closing or restarting it is the death of a process for what is still out: lncli runs are ended, requests being answered are cut, no answer of an
// lncli run or of a fetch (its body read by text, json or arrayBuffer) reaches the closed faucet, and none it starts later runs.
//
// NO REAL WAITING, WHERE A TEST ASKS FOR IT:
// `clock: true` - now() and the faucet's timers are on a clock the test moves: `await faucet.pass(ms)` runs what falls due in those ms, in order,
// letting what each timer set going run first; `await faucet.during(ask)` runs the one-shot ones one after another until that promise settles. Closing or restarting then drops the faucet's timers too.
// `lncli: true` - the made-up lncli at FAUCET_LNCLI (a node script) runs in this process, not as a child: the same text, the same arguments, the
// same output and exit code. Its own timers and execFile's `timeout` are on the clock. `lncli: (args) => answer` - a function instead of a script:
// it returns { out, err, code, hang }, or a promise of one that the test settles when it says so.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { format } from 'node:util';
import { openFaucet } from '../tools/faucet.mjs';

/** A test's wait for what should happen next, a turn at a time: past 2000 turns it ends with what never came. A loop with no end of its own outlives
 *  node's time limit: the test is marked failed, the loop and the open servers keep the process. */
export async function until(what, seen, turn = () => new Promise((ok) => setTimeout(ok, 5))) {
  for (let turns = 0; !seen(); turns++) { if (turns === 2000) throw new Error(`never came: ${what}`); await turn(); }
}

function movedClock(fetching, answering) {
  const due = new Set();
  let ahead = 0, made = 0;
  const now = () => Date.now() + ahead;
  const add = (fn, ms, every, args) => { const t = { fn, args, every, at: now() + Math.max(0, Number(ms) || 0), made: made++, ref: () => t, unref: () => t, hasRef: () => false }; due.add(t); return t; };
  const clear = (t) => { due.delete(t); };
  const timers = { setTimeout: (fn, ms, ...a) => add(fn, ms, 0, a), setInterval: (fn, ms, ...a) => add(fn, ms, Math.max(1, Number(ms) || 0), a), clearTimeout: clear, clearInterval: clear };
  // a few real ms for what was set going (a request arriving, a file), and as long as an lncli answer is on its way or, to a second, a fetch is out
  const settle = async () => { const t0 = Date.now(); do { await new Promise((ok) => setTimeout(ok, 5)); } while (answering() || (fetching() && Date.now() - t0 < 1000)); };
  const next = (of = () => true) => [...due].filter(of).sort((a, b) => a.at - b.at || a.made - b.made)[0];
  const fire = async (t) => { ahead += Math.max(0, t.at - now()); if (t.every) t.at += t.every; else due.delete(t); t.fn(...t.args); await settle(); };
  const pass = async (ms) => {
    const end = now() + ms;
    await settle();
    for (let t = next(); t && t.at <= end; t = next()) await fire(t);
    ahead += Math.max(0, end - now());
  };
  // one timer after another until `p` settles: an ask whose answer waits for the faucet's own timers. A repeating one (the sweep) fires on its turn, on the
  // way to a one-shot one, never for its own sake: no answer waits for it, and alone it would move the clock by minutes while the request is on its way
  const during = async (p) => {
    let done = false;
    p.then(() => { done = true; }, () => { done = true; });
    await settle();
    await until('the answer during() waits for', () => done, () => (next((x) => !x.every) ? fire(next()) : settle()));
    return p;
  };
  return { now, timers, pass, during, advance: (ms) => { ahead += ms; }, drop: () => due.clear() };
}

class Exit { constructor(code) { this.code = code; } }

/** The made-up lncli's node script, run here: `io` takes what it prints and its exit code. */
function runScript(file, args, io, timers) {
  const text = readFileSync(file, 'utf8');
  if (!/^#!.*node/.test(text)) throw new Error(`${file} is not a node script: give the fixture a function as lncli`);
  let waiting = 0;
  const proc = { argv: [process.execPath, file, ...args], env: process.env, execPath: process.execPath, pid: process.pid, exitCode: 0,
    exit: (code) => { io.exit(code ?? proc.exitCode); throw new Exit(code); }, on: () => proc,
    stdout: { write: (x, cb) => { io.print(String(x)); if (cb) later(cb, 0); return true; } }, stderr: { write: (x, cb) => { io.printErr(String(x)); if (cb) later(cb, 0); return true; } } };
  const step = (fn) => {
    try { fn(); if (!waiting) io.exit(proc.exitCode); } catch (e) { if (!(e instanceof Exit)) { io.printErr(`${e?.stack || e}\n`); io.exit(1); } }
  };
  const later = (fn, ms, ...a) => { waiting++; return timers.setTimeout(() => { waiting--; step(() => fn(...a)); }, ms); };
  const say = (to) => (...a) => to(`${format(...a)}\n`);
  const body = new Function('require', 'process', 'console', 'setTimeout', text.replace(/^#!.*/, ''));
  step(() => body(createRequire(file), proc, { log: say(io.print), error: say(io.printErr), warn: say(io.printErr) }, later));
}

/** execFile without a child: the script at `file`, or what the test's `answer` says. */
function madeUp(answer, timers, onItsWay) {
  return (file, args, opts, done) => {
    let out = '', err = '', over = false, limit = null;
    const most = opts?.maxBuffer ?? 1024 * 1024;   // execFile's: past it the run fails, with what fitted
    const end = (e) => {
      if (over) return; over = true; timers.clearTimeout(limit);
      const full = Buffer.byteLength(out) > most || Buffer.byteLength(err) > most;
      const error = full ? Object.assign(new RangeError('stdout maxBuffer length exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }) : e;
      onItsWay(1);
      setImmediate(() => { onItsWay(-1); done(error, out.slice(0, most), err.slice(0, most)); });
    };
    const io = { print: (x) => { out += x; }, printErr: (x) => { err += x; },
      exit: (code) => end(code ? Object.assign(new Error(`Command failed: ${file}\n${err}`), { code }) : null) };
    if (opts?.timeout) limit = timers.setTimeout(() => end(Object.assign(new Error(`Command failed: ${file}`), { killed: true, signal: 'SIGTERM' })), opts.timeout);
    if (answer === true) runScript(file, args, io, timers);
    else Promise.resolve(answer(args)).then((a) => { if (over) return; io.print(a?.out || ''); io.printErr(a?.err || ''); if (!a?.hang) io.exit(a?.code || 0); });
    return { kill: () => { over = true; timers.clearTimeout(limit); }, stdout: { destroy() {} }, stderr: { destroy() {} } };
  };
}

/** `deps`: openFaucet's fetch, execFile and timers, for made-up services; the real ones when left out. `clock` and `lncli`: above. */
export async function faucetFixture(dir, env = {}, deps = {}) {
  const files = { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'), FAUCET_FOUNDING_FILE: join(dir, 'founding.jsonl'), FAUCET_FOUNDING_STATE: join(dir, 'founding-state.json') };
  // src/feedback-store.js reads this one from the process itself, where a faucet of its own has it
  if (env.FAUCET_TEAM_HOSTS !== undefined) process.env.FAUCET_TEAM_HOSTS = env.FAUCET_TEAM_HOSTS;
  let ahead = 0, faucet = null, flying = 0, answers = 0;
  const out = new Set(), asked = new Set();
  const clock = deps.clock ? movedClock(() => flying > 0, () => answers > 0) : null;
  const now = clock ? clock.now : () => Date.now() + ahead;
  const timers = clock ? clock.timers : globalThis;
  const real = deps.lncli ? madeUp(deps.lncli, timers, (n) => { answers += n; }) : deps.execFile || execFile;
  let life = 0;   // one more at each end()
  // A CLOSED FAUCET STARTS NOTHING AND HEARS NOTHING: each open holds its own life for lncli, fetch and the clock's timers. A call it starts after its
  // end() runs nothing, and no answer comes of one it started before.
  const gone = { kill() {}, stdout: { destroy() {} }, stderr: { destroy() {} } };
  const run = (at) => (file, args, opts, done) => { if (at !== life) return gone; const c = real(file, args, opts, (...a) => { if (out.delete(c)) done(...a); }); out.add(c); return c; };
  const never = () => new Promise(() => {});
  const still = (p, at) => p.then((v) => (at === life ? v : never()), (e) => { if (at === life) throw e; return never(); });
  const get = (at) => async (...a) => {
    if (at !== life) return never();
    flying++;
    const r = await still((deps.fetch || globalThis.fetch)(...a).finally(() => { flying--; }), at);
    for (const m of ['text', 'json', 'arrayBuffer']) { const read = r[m]?.bind(r); if (read) r[m] = () => still(read(), at); }
    return r;
  };
  const only = (at, set) => (...a) => (at === life ? set(...a) : { ref() {}, unref() { return this; } });
  // the pipes too: a shell script's own child holds them open after the script is killed
  const end = () => { life++; faucet.close(); clock?.drop(); for (const res of asked) res.destroy(); for (const c of out) { c.kill('SIGKILL'); c.stdout.destroy(); c.stderr.destroy(); } out.clear(); };
  const open = async () => {
    const at = life, own = clock && { ...timers, setTimeout: only(at, timers.setTimeout), setInterval: only(at, timers.setInterval) };
    faucet = openFaucet({ env: { ...files, ...env }, now, ...(clock ? { timers: own } : {}), ...deps, execFile: run(at), fetch: get(at) });
    // what openFaucet set to run at once (the book's fold, the pending sends) has run
    await (clock ? clock.pass(0) : new Promise((ok) => setTimeout(ok, 0)));
  };
  await open();
  const server = createServer((req, res) => { asked.add(res); res.on('close', () => asked.delete(res)); faucet.handler(req, res); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    now,
    advance: clock ? clock.advance : (ms) => { ahead += ms; },   // the clock jumps, nothing runs
    pass: clock?.pass,
    during: clock?.during,
    restart: async () => { end(); await open(); },
    close: () => { end(); server.close(); server.closeAllConnections(); },
  };
}
