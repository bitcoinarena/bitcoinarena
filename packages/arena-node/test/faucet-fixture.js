// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAUCET IN THE TEST'S OWN PROCESS (kanban #7570): openFaucet() of tools/faucet.mjs behind a loopback server, with a clock the test moves. Its
// files go into `dir`, and it sees only the `env` given here, nothing of process.env. restart() closes it and opens it again on the same files.
import { createServer } from 'node:http';
import { join } from 'node:path';
import { openFaucet } from '../tools/faucet.mjs';

/** `deps`: openFaucet's fetch, execFile and timers, for made-up services; the real ones when left out. */
export async function faucetFixture(dir, env = {}, deps = {}) {
  const files = { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'), FAUCET_FOUNDING_FILE: join(dir, 'founding.jsonl'), FAUCET_FOUNDING_STATE: join(dir, 'founding-state.json') };
  let ahead = 0, faucet = null;
  const now = () => Date.now() + ahead;
  const open = async () => {
    faucet = openFaucet({ env: { ...files, ...env }, now, ...deps });
    await new Promise((ok) => setTimeout(ok, 0));   // what openFaucet set to run at once (the book's fold, the pending sends) has run
  };
  await open();
  const server = createServer((req, res) => faucet.handler(req, res));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    now,
    advance: (ms) => { ahead += ms; },
    restart: async () => { faucet.close(); await open(); },
    close: () => { faucet.close(); server.close(); server.closeAllConnections(); },
  };
}
