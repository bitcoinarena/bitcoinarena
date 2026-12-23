// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5828: a loaded runner holds a test's event loop past Node's 5 s keep-alive, and the next POST goes out on a socket the server is
// closing (ECONNRESET). tools/test-tmp.mjs loads this into every node process of a test run; a server with its own keep-alive keeps it.
import http from 'node:http';
import https from 'node:https';

for (const { Server } of [http, https]) {
  const { listen } = Server.prototype;
  Server.prototype.listen = function (...args) {
    if (this.keepAliveTimeout === 5000) this.keepAliveTimeout = 30_000;
    return listen.apply(this, args);
  };
}
