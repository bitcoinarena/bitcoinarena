// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAYER'S LINE, CUT FOR REAL (kanban #7010): the browser goes out through a relay on this machine that can tear every connection, or go silent on them, and come
// back. Playwright's stand-in sockets do not behave like a torn line (kanban #6959): the page never saw its connections break.
import http from 'node:http'; import net from 'node:net';

/** A relay for `--proxy-server`: { url, cut(ms, mode), cuts, close() }. mode 'torn': every connection is closed; 'silent': they stay and carry nothing more. New ones fail until it is back. */
export async function startLine() {
  const pairs = new Set(), cuts = []; let downUntil = 0;
  const gone = () => Date.now() < downUntil;
  const srv = http.createServer((q, a) => { a.writeHead(501); a.end(); });   // the game speaks https and wss only: CONNECT
  srv.on('connect', (q, a, head) => {
    a.on('error', () => {}); if (gone()) { a.destroy(); return; }
    const i = q.url.lastIndexOf(':'), b = net.connect(Number(q.url.slice(i + 1)) || 443, q.url.slice(0, i).replace(/^\[|\]$/g, '')), p = { a, b };
    pairs.add(p); const end = () => { pairs.delete(p); a.destroy(); b.destroy(); };
    b.on('connect', () => { if (gone()) { end(); return; } a.write('HTTP/1.1 200 OK\r\n\r\n'); if (head.length) b.write(head); a.pipe(b); b.pipe(a); });
    for (const s of [a, b]) { s.on('error', end); s.on('close', end); }
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}`, cuts,
    cut(ms, mode = 'silent') {
      downUntil = Date.now() + ms; cuts.push({ at: Date.now(), ms, mode, connections: pairs.size });
      const now = [...pairs]; if (mode === 'torn') { for (const { a, b } of now) { a.destroy(); b.destroy(); } return; }
      // silent: nothing more gets through on them, also not once the line is back - then they break, as a phone's do when it changes its network
      for (const { a, b } of now) { a.unpipe(b); b.unpipe(a); a.pause(); b.pause(); }
      setTimeout(() => { for (const { a, b } of now) { a.destroy(); b.destroy(); } }, ms);
    },
    close: () => new Promise((ok) => { for (const { a, b } of pairs) { a.destroy(); b.destroy(); } srv.close(ok); }) };
}
