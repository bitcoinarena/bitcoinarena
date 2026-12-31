// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5828: tests that pass alone went red on a loaded runner with ECONNRESET - the event loop was held past a test seat's 5 s
// keep-alive, and the next POST went out on the socket the seat was closing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WRAPPER = fileURLToPath(new URL('../../../tools/test-tmp.mjs', import.meta.url));

// a node process the run starts itself, as a test starts main.js
const SEAT = `
import { createServer } from 'node:http';
const server = createServer((req, res) => res.end('answered'));
const own = createServer();
own.keepAliveTimeout = 1000;
for (const s of [server, own]) await new Promise((r) => s.listen(0, '127.0.0.1', r));
const post = () => fetch('http://127.0.0.1:' + server.address().port, { method: 'POST', body: 'x' }).then((r) => r.text(), (e) => e.cause?.code ?? e.message);
await Promise.all([post(), post(), post()]);
const end = Date.now() + 7000;
while (Date.now() < end);
console.log(JSON.stringify({ afterStall: [await post(), await post(), await post()], own: own.keepAliveTimeout }));
process.exit(0);
`;
const RUN = `require('node:child_process').execFileSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(SEAT)}], { stdio: 'inherit' })`;

test('#5828: a POST after the loop was held 7 s still reaches a test server; a server with its own keep-alive keeps it', () => {
  const env = { ...process.env, ARENA_TEST_APPS: '0' };
  delete env.NODE_OPTIONS;   // what this run's own wrapper added is not what is tested
  const out = execFileSync(process.execPath, [WRAPPER, '-e', RUN], { env, encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual(JSON.parse(out), { afterStall: ['answered', 'answered', 'answered'], own: 1000 });
});

// A connection that stood idle for almost as long as the server keeps it, a request written to it, and the server held for 2 s before it reads that
// request. The hold sits in a socket callback, as a seat's own work does: the idle time is judged after it, before the request is read.
const HELD = `
import { createServer } from 'node:http';
import { connect } from 'node:net';
const server = createServer((req, res) => res.end('answered'));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address(), kept = connect(port, '127.0.0.1');
let say;
kept.on('data', () => say('answered')).on('error', (e) => say(e.code)).on('close', () => say('closed'));
const ask = () => new Promise((r) => { say = r; kept.write('GET / HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n'); });
const first = await ask();
await new Promise((r) => setTimeout(r, 30_000));
const second = await new Promise((done) => connect(port, '127.0.0.1').on('connect', () => { done(ask()); const end = Date.now() + 2000; while (Date.now() < end); }));
console.log(JSON.stringify([first, second]));
process.exit(0);
`;
test('#7793: a request that waits at a held test server is read, not cut off by the end of the idle time', () => {
  const env = { ...process.env, ARENA_TEST_APPS: '0' };
  delete env.NODE_OPTIONS;
  const run = `require('node:child_process').execFileSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(HELD)}], { stdio: 'inherit' })`;
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [WRAPPER, '-e', run], { env, encoding: 'utf8', timeout: 90_000 })), ['answered', 'answered']);
});
