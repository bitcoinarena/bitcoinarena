// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOSTING TEST AT THE END OF AN INSTALL OR AN UPDATE (multiplayer_p2p.md §25B.9, kanban #3984): the installer sets up nothing for hosting - no
// name, no DNS record, no certificate, no port - and once the node runs it asks the node, on this machine, to have three census nodes test it from
// outside through its public address (GET /hosting/self-test, loopback only), and shows the one line: "Hosting: ready", "Hosting: test tomorrow"
// or "Hosting: not ready - <the one reason> - <the one thing to do>". It never fails the install: a node that is not ready yet still runs.
/** -> { ok, line, state, results: [{ peer, passed, step, why, mbps }], why } */
export async function hostingSelfCheck({ port, fetcher = fetch, timeoutMs = 300000 } = {}) {
  try {
    const r = await fetcher(`http://127.0.0.1:${port}/hosting/self-test`, { signal: AbortSignal.timeout(timeoutMs) });
    const j = r && r.ok && typeof r.json === 'function' ? await r.json() : null;
    if (!j || !j.status || typeof j.status.line !== 'string') return { ok: false, line: null, why: `the node did not say (${r ? r.status : 'no answer'})` };
    const results = j.test && Array.isArray(j.test.results) ? j.test.results : [];
    return { ok: true, line: j.status.line, state: j.status.state, warning: j.status.warning || null, stake: j.status.stake || null, results, why: j.test && !j.test.ok ? j.test.why : null };
  } catch (e) { return { ok: false, line: null, why: e.message }; }
}
