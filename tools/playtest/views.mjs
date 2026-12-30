// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHERE THE PLAY TEST LOOKS (kanban #5209): no browser here, so the node tests can load it.
//
// 1. The play view. Since #5126/#5131 (owner ruling #5128, no new tabs for stakes) the lobby opens the hoster's /play/<round> in a frame of its
//    own tab (#arena-play-frame) for a client that frames (Rock Paper Scissors from v18, Up or Down from v30). The tab's url stays /site/. A test
//    that looked only for a TAB whose url has /play/ never found the move buttons: live 12-16 22:53Z and 12-17 06:06Z, "moved: none", and no
//    seat held an entry for the round. playViews gives the tabs and the frames whose url has /play/, the frames first.
// 2. The rounds list. One seat's /rounds can answer an HTML error page (12-17 06:31Z, Next Block: "Unexpected token '<'"). roundsFrom reads the
//    list from the first seat that answers JSON and says what the others answered, instead of failing the step.

/** The play views of a browser context: frames (of any tab) whose url has /play/, then tabs whose url has /play/. */
export function playViews(pages) {
  const frames = [], tabs = [];
  for (const pg of pages) {
    const main = pg.mainFrame ? pg.mainFrame() : null;
    for (const f of (pg.frames ? pg.frames() : [])) if (f !== main && /\/play\//.test(f.url())) frames.push(f);
    if (/\/play\//.test(pg.url())) tabs.push(pg);
  }
  return [...frames, ...tabs];
}

/** The /rounds urls to try: the one asked for first, then the same path on the fallback seats (ROUNDS_FALLBACK, comma separated hosts). */
export function roundsUrls(first, fallback = '') {
  const out = [first];
  let path = '/rounds';
  try { path = new URL(first).pathname || path; } catch { /* keep */ }
  for (const h of String(fallback).split(',').map((s) => s.trim()).filter(Boolean)) {
    const u = /^https?:\/\//.test(h) ? h.replace(/\/+$/, '') + path : `https://${h}.testnet.bitcoinarena.io${path}`;
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

/** The rounds list from the first url that answers a JSON object with rounds; -> { d, url, tried: [why per url before it] }; throws naming every answer. */
export async function roundsFrom(urls, { fetchFn = fetch, timeoutMs = 30000, retryMs = 0, pauseMs = 5000 } = {}) {
  // kanban #7007: the lists are asked again for retryMs before the start is given up (a line that drops packets for a moment)
  for (const until = Date.now() + retryMs; ;) {
    try { return await roundsOnce(urls, { fetchFn, timeoutMs }); } catch (e) { if (Date.now() + pauseMs >= until) throw e; }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
}

async function roundsOnce(urls, { fetchFn, timeoutMs }) {
  const tried = [];
  for (const url of urls) {
    try {
      const r = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
      const body = await r.text();
      let d = null;
      try { d = JSON.parse(body); } catch { /* not JSON */ }
      if (r.ok && d && Array.isArray(d.rounds)) return { d, url, tried };
      tried.push(`${url}: ${r.status} ${String(r.headers && r.headers.get ? r.headers.get('content-type') || '' : '')} ${body.slice(0, 60).replace(/\s+/g, ' ')}`.trim());
    } catch (e) {
      tried.push(`${url}: ${String(e && e.message || e).slice(0, 80)}`);
    }
  }
  throw new Error(`no seat answered its rounds list: ${tried.join(' | ')}`);
}
