// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5828: a loaded runner holds a test's event loop past Node's 5 s keep-alive, and the next POST goes out on a socket the server is
// closing (ECONNRESET). tools/test-tmp.mjs loads this into every node process of a test run; a server with its own keep-alive keeps it.
// The caller is told those 30 s and lets go of the connection after them. The server itself waits ten minutes more: one held for 2 s with a request
// already waiting at it otherwise finds the 30 s over first, and closes the connection before it reads that request (kanban #7793).
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

for (const { Server } of [http, https]) {
  const { listen } = Server.prototype;
  Server.prototype.listen = function (...args) {
    if (this.keepAliveTimeout === 5000) { this.keepAliveTimeout = 30_000; this.keepAliveTimeoutBuffer = 600_000; }
    return listen.apply(this, args);
  };
}

// THE TESTS' SEATS HAVE NAMES NO HOST ANSWERS TO (http://node1): a runner whose resolver is slow took 20 s to say so, and what waited behind the ask came
// too late (window-10, 12-26). They are not asked for at all; the answer is the one a quick resolver gives
const { lookup } = dns;
const named = function (host, ...rest) {
  if (!/^node\d+$/.test(host)) return lookup.call(this, host, ...rest);
  const error = Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', hostname: host });
  process.nextTick(rest.at(-1), error);
};
dns.lookup = Object.defineProperties(named, Object.getOwnPropertyDescriptors(lookup));   // what util.promisify reads of it too
syncBuiltinESMExports();   // for `import { lookup } from 'node:dns'`
