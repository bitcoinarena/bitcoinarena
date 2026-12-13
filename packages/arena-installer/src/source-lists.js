// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE INSTALLER'S OUTSIDE SERVICES ARE LISTS (§25A.6, kanban #3972, #3924 step 7): "The installer's chain bridge, chain test and faucet
// addresses become lists of this table; one address of the developers may be in a list and may never be the only entry."
//
//   electrum  the chain bridge's header and transaction servers and the chain test's: in order, the next when one fails
//             (ssl://host:port, tcp://host:port, wss://host[:port]/path)
//   esplora   the chain bridge's block APIs and the chain test's second sources (https://.../api): each in turn until one answers
//   faucet    test coins: an Arena faucet answers POST { address, sats } (tried in order); page:<url> is a public faucet a person opens
//
// The lists live in state.json `sources` (a kind not named there is this release's default list) and are edited by `bitcoinarena sources`
// (any machine, headless too) or the setup page (POST /api/sources). Every list is checked when it is written: it parses, it is not empty,
// it names at most one address of the developers, and never only theirs. The node's own lists (arena.conf bitcoind_url, the release
// sources, the relays) are the node's (kanban #3971).
import { TESTNET4_ELECTRUM, TESTNET4_ESPLORA } from './chain-test.js';
import { ARENA_ESPLORA } from './chain-bridge.js';

export const SOURCE_KINDS = Object.freeze(['electrum', 'esplora', 'faucet']);
/** The developers' domains: an address under one of them is theirs. */
export const DEVELOPER_DOMAINS = Object.freeze(['bitcoinarena.io', 'bitcoin-arena.io']);
/** The Arena faucet (kanban #635), the developers'. */
export const ARENA_FAUCET = 'https://tn4.bitcoinarena.io/faucet';
/** Public testnet4 faucets of other operators, opened by a person (the setup page's guided way). */
export const PUBLIC_FAUCET_PAGES = Object.freeze(['https://mempool.space/testnet4/faucet', 'https://faucet.testnet4.dev/', 'https://coinfaucet.eu/en/btc-testnet4/']);
const MAX_ENTRIES = 16;

/** An Electrum server as an entry: ssl://host:port, tcp://host:port, wss://host[:port]/path. */
export function electrumEntry(e) {
  if (e.ws) return `${e.tls === false ? 'ws' : 'wss'}://${e.host}${Number(e.port) && Number(e.port) !== (e.tls === false ? 80 : 443) ? `:${e.port}` : ''}${e.path || '/'}`;
  return `${e.tls === false ? 'tcp' : 'ssl'}://${e.host}:${e.port}`;
}
/** An entry as the Electrum server the bridge and the chain test take: { host, port, tls, ws?, path?, note } - or null. */
export function electrumOf(entry) {
  const m = /^(ssl|tls|tcp|wss|ws):\/\/([a-z0-9.-]+|\[[0-9a-f:]+\])(?::(\d{1,5}))?(\/[^\s]*)?$/i.exec(String(entry || '').trim());
  if (!m) return null;
  const scheme = m[1].toLowerCase(), ws = scheme === 'ws' || scheme === 'wss', tls = scheme !== 'tcp' && scheme !== 'ws';
  const port = m[3] ? Number(m[3]) : ws ? (tls ? 443 : 80) : null;
  if (!port || port > 65535 || (!ws && m[4] && m[4] !== '/')) return null;
  const known = TESTNET4_ELECTRUM.find((x) => x.host === m[2].toLowerCase() && Number(x.port) === port);
  return { host: m[2].toLowerCase(), port, tls, ...(ws ? { ws: true, path: m[4] || '/' } : {}), note: known ? known.note : m[2].toLowerCase() };
}
const httpsUrl = (s) => { try { const u = new URL(String(s).trim()); return u.protocol === 'https:' || u.protocol === 'http:' ? u : null; } catch { return null; } };
/** A faucet entry: { api: url } for an Arena faucet, { page: url } for a public one - or null. */
export function faucetOf(entry) {
  const s = String(entry || '').trim();
  if (s.startsWith('page:')) { const u = httpsUrl(s.slice(5)); return u ? { page: u.href } : null; }
  const u = httpsUrl(s);
  return u ? { api: u.href.replace(/(?<!\/)\/+$/, '') } : null;
}
/** The host an entry names, for the developers' rule. */
export function hostOf(kind, entry) {
  if (kind === 'electrum') { const e = electrumOf(entry); return e ? e.host : null; }
  if (kind === 'faucet') { const f = faucetOf(entry); return f ? new URL(f.api || f.page).hostname : null; }
  const u = httpsUrl(entry); return u ? u.hostname : null;
}
export const isDevelopers = (host) => !!host && DEVELOPER_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));

/** This release's lists. ARENA_FAUCET_URL, when set, is the first faucet (as it was the only one). */
export function defaultSources(env = process.env) {
  const faucetFirst = env.ARENA_FAUCET_URL && faucetOf(env.ARENA_FAUCET_URL) ? [String(env.ARENA_FAUCET_URL).replace(/(?<!\/)\/+$/, '')] : [];
  return {
    electrum: TESTNET4_ELECTRUM.map(electrumEntry),
    esplora: [ARENA_ESPLORA, ...TESTNET4_ESPLORA.map((x) => x.esplora)],
    faucet: [...new Set([...faucetFirst, ARENA_FAUCET])].concat(PUBLIC_FAUCET_PAGES.map((p) => `page:${p}`)),
  };
}

/** Why a list may not be written, or null: every entry parses, none twice, 1 to 16, at most one of the developers' and never only theirs. */
export function sourceListRefusal(kind, list) {
  if (!SOURCE_KINDS.includes(kind)) return `${kind} is no source list: ${SOURCE_KINDS.join(', ')}`;
  if (!Array.isArray(list) || !list.length) return `the ${kind} list is empty: it names at least one source`;
  if (list.length > MAX_ENTRIES) return `the ${kind} list names ${list.length} sources; at most ${MAX_ENTRIES}`;
  const parse = kind === 'electrum' ? electrumOf : kind === 'faucet' ? faucetOf : httpsUrl;
  const bad = list.find((x) => !parse(x));
  if (bad !== undefined) return `${bad} is no ${kind} source (${kind === 'electrum' ? 'ssl://host:port, tcp://host:port or wss://host/path' : kind === 'faucet' ? 'an https address, or page:<https address> for a page a person opens' : 'an https address'})`;
  const norm = list.map((x) => (kind === 'electrum' ? electrumEntry(electrumOf(x)) : String(x).trim().replace(/(?<!\/)\/+$/, '')));
  if (new Set(norm).size !== norm.length) return `the ${kind} list names one source twice`;
  const dev = list.filter((x) => isDevelopers(hostOf(kind, x)));
  if (dev.length > 1) return `the ${kind} list names ${dev.length} addresses of the developers (${dev.join(', ')}); one may be in a list (§25A.6)`;
  if (dev.length === list.length) return `the ${kind} list names only the developers' ${dev[0]}: it may never be the only entry (§25A.6) - add another operator's`;
  return null;
}

/** A node's lists: state.json `sources`, a kind it does not name (or names wrongly) this release's default. */
export function sourcesOf(state, env = process.env) {
  const d = defaultSources(env), own = (state && state.sources) || {};
  const out = {};
  for (const k of SOURCE_KINDS) out[k] = Array.isArray(own[k]) && !sourceListRefusal(k, own[k]) ? [...own[k]] : d[k];
  return out;
}
/** The Electrum servers of a node's list, as the bridge takes them. */
export const electrumServersOf = (state, env) => sourcesOf(state, env).electrum.map(electrumOf).filter(Boolean);
/** The block APIs of a node's list. */
export const esplorasOf = (state, env) => sourcesOf(state, env).esplora.map((x) => String(x).trim().replace(/(?<!\/)\/+$/, ''));
/** The chain test's second sources: the Electrum servers, then the Esplora APIs. */
export const chainTestListOf = (state, env) => [...electrumServersOf(state, env), ...esplorasOf(state, env).map((esplora) => ({ esplora, note: new URL(esplora).hostname }))];
/** The faucets: { apis: [url], pages: [url] }. */
export function faucetsOf(state, env) {
  const all = sourcesOf(state, env).faucet.map(faucetOf).filter(Boolean);
  return { apis: all.filter((f) => f.api).map((f) => f.api), pages: all.filter((f) => f.page).map((f) => f.page) };
}

/**
 * ONE EDIT OF A LIST: `op` set (the whole list), add (at the end, or `at` a position from 1), remove, reset (this release's default).
 * -> { ok, kind, list, sources (state.json's next `sources`) } | { ok: false, why }. Nothing is written here.
 */
export function editSources(state, { op, kind, entries = [], at = null }, env = process.env) {
  if (!SOURCE_KINDS.includes(kind)) return { ok: false, why: `${kind || '(none)'} is no source list: ${SOURCE_KINDS.join(', ')}` };
  const now = sourcesOf(state, env)[kind];
  let list;
  if (op === 'reset') list = defaultSources(env)[kind];
  else if (op === 'set') list = entries.map(String);
  else if (op === 'add') {
    if (!entries.length) return { ok: false, why: 'name the source to add' };
    const i = at === null ? now.length : Math.max(0, Math.min(now.length, Number(at) - 1));
    list = [...now.slice(0, i), ...entries.map(String), ...now.slice(i)];
  } else if (op === 'remove') {
    if (!entries.length) return { ok: false, why: 'name the source to remove' };
    const gone = new Set(entries.map((x) => String(x).trim().replace(/(?<!\/)\/+$/, '')));
    list = now.filter((x) => !gone.has(String(x).trim().replace(/(?<!\/)\/+$/, '')));
    if (list.length === now.length) return { ok: false, why: `the ${kind} list does not name ${entries.join(', ')}` };
  } else return { ok: false, why: `${op || '(none)'}: set, add, remove or reset` };
  const why = sourceListRefusal(kind, list);
  if (why) return { ok: false, why };
  const own = { ...((state && state.sources) || {}) };
  if (op === 'reset') delete own[kind]; else own[kind] = list;
  return { ok: true, kind, list, sources: own };
}

/** How many operators a chain list reaches (hosts' registrable names, the developers' counted once): §25A.6 asks for three besides them. */
export function chainOperators(state, env) {
  const s = sourcesOf(state, env);
  const names = new Set();
  for (const [k, xs] of [['electrum', s.electrum], ['esplora', s.esplora]]) for (const x of xs) {
    const h = hostOf(k, x); if (!h || isDevelopers(h) || h === 'localhost' || /^[0-9.]+$|^\[|:/.test(h)) continue;   // an address of this machine is no operator
    names.add(h.split('.').slice(-2).join('.'));
  }
  return [...names];
}
