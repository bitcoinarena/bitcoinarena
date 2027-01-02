// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE WINDOW OF A LOGIN PAGE for the tests of the stage (kanban #5414): only what verify-stage.js and installPocket call; the frame's window notes what it is told
export function stageWindow(href) {
  const heard = new Map(), kept = new Map(), went = [], on = (t) => heard.get(t) || heard.set(t, new Set()).get(t);
  // THE TAB'S JOINT HISTORY (kanban #8110): one list of steps; `top` is the login page's entry (its state), shared by the steps the frame adds above it; `frame` what the frame shows there.
  // A model of our own calls, not of a browser's history order
  const list = [{ top: { state: null }, frame: null }];
  let pos = 0;
  const add = (e) => { list.splice(pos + 1, list.length, e); pos++; };
  const history = { get state() { return list[pos].top.state; }, pushState(state) { add({ top: { state }, frame: list[pos].frame }); }, replaceState(state) { list[pos].top.state = state; },
    go(n) { press(-n); } };
  // `n` presses of back in a row: the browser moves first, the page hears of it afterwards
  const press = (n = 1) => { let pops = 0; for (let i = 0; i < n && pos > 0; i++, pos--) if (list[pos - 1].top !== list[pos].top) pops++; for (let i = 0; i < pops; i++) for (const f of [...on('popstate')]) f({ state: history.state }); };
  const el = (tag) => ({ tag, kids: [], attrs: {}, append(...k) { for (const x of k) { x.up = this; this.kids.push(x); } }, remove() { if (this.up) this.up.kids = this.up.kids.filter((x) => x !== this); }, setAttribute(k, v) { this.attrs[k] = v; },
    ...(tag === 'iframe' ? { contentWindow: { told: [], postMessage(m, to) { this.told.push([m, to]); } }, loads: new Set(), addEventListener(t, f) { if (t === 'load') this.loads.add(f); } } : {}) });
  const body = el('body'), classes = new Set(); body.classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c) };
  const at = new URL(href);
  const win = { location: { href, origin: at.origin, protocol: at.protocol, hostname: at.hostname, pathname: at.pathname, search: at.search, replace: (u) => went.push(u) }, opener: null,
    history, addEventListener: (t, f) => on(t).add(f), removeEventListener: (t, f) => on(t).delete(f),
    sessionStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) },
    document: { cookie: '', body, createElement: el, addEventListener() {} } };
  const shownFrame = () => body.kids.find((k) => k.id === 'stage')?.kids.find((k) => k.tag === 'iframe') || null;
  const load = () => { for (const f of [...(shownFrame()?.loads || [])]) f({ type: 'load' }); };
  return { win, body, classes, kept, went, press, load, steps: () => list.length, frameAt: () => list[pos].frame,
    // a page of the frame: `navigate` another one, with a step of its own and a load; `step` one the lobby pushes itself
    navigate: (url) => { add({ top: list[pos].top, frame: url }); load(); }, step: (url) => add({ top: list[pos].top, frame: url }),
    // how many presses of back leave the frame where it is
    free: () => { let k = 0; while (pos - k > 0 && list[pos - k - 1].frame === list[pos].frame) k++; return k; },
    box: () => body.kids.find((k) => k.id === 'stage') || null, frame: () => body.kids.find((k) => k.id === 'stage')?.kids.find((k) => k.tag === 'iframe') || null,
    say: (source, origin, data) => { for (const f of [...on('message')]) f({ source, origin, data }); } };
}
