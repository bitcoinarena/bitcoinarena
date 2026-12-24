// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAUCET IN THE TEST'S OWN PROCESS (kanban #7570): openFaucet() of tools/faucet.mjs behind a loopback server, with a clock the test moves. Its
// files go into `dir`, and openFaucet sees only the `env` given here. restart() closes it and opens it again on the same files.
// Closing or restarting it is the death of a process for what is still out: lncli runs are ended, requests being answered are cut, and no answer of
// an lncli run or of a fetch (its body read by text, json or arrayBuffer) reaches the closed faucet.
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { openFaucet } from '../tools/faucet.mjs';

/** `deps`: openFaucet's fetch, execFile and timers, for made-up services; the real ones when left out. */
export async function faucetFixture(dir, env = {}, deps = {}) {
  const files = { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'), FAUCET_FOUNDING_FILE: join(dir, 'founding.jsonl'), FAUCET_FOUNDING_STATE: join(dir, 'founding-state.json') };
  // src/feedback-store.js reads this one from the process itself, where a faucet of its own has it
  if (env.FAUCET_TEAM_HOSTS !== undefined) process.env.FAUCET_TEAM_HOSTS = env.FAUCET_TEAM_HOSTS;
  let ahead = 0, faucet = null;
  const now = () => Date.now() + ahead;
  const out = new Set(), asked = new Set();
  let life = 0;   // one more at each end(): an answer asked for in an earlier life never comes
  const run = (file, args, opts, done) => { const c = execFile(file, args, opts, (...a) => { if (out.delete(c)) done(...a); }); out.add(c); return c; };
  const still = (p, at) => { const never = new Promise(() => {}); return p.then((v) => (at === life ? v : never), (e) => { if (at === life) throw e; return never; }); };
  const get = async (...a) => {
    const at = life, r = await still((deps.fetch || globalThis.fetch)(...a), at);
    for (const m of ['text', 'json', 'arrayBuffer']) { const read = r[m]?.bind(r); if (read) r[m] = () => still(read(), at); }
    return r;
  };
  // the pipes too: a shell script's own child holds them open after the script is killed
  const end = () => { life++; faucet.close(); for (const res of asked) res.destroy(); for (const c of out) { c.kill('SIGKILL'); c.stdout.destroy(); c.stderr.destroy(); } out.clear(); };
  const open = async () => {
    faucet = openFaucet({ env: { ...files, ...env }, now, execFile: run, ...deps, fetch: get });
    await new Promise((ok) => setTimeout(ok, 0));   // what openFaucet set to run at once (the book's fold, the pending sends) has run
  };
  await open();
  const server = createServer((req, res) => { asked.add(res); res.on('close', () => asked.delete(res)); faucet.handler(req, res); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    now,
    advance: (ms) => { ahead += ms; },
    restart: async () => { end(); await open(); },
    close: () => { end(); server.close(); server.closeAllConnections(); },
  };
}
