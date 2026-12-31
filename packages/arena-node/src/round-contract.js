// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// IS THIS CONTRACT THE ROUND'S? (kanban #7216, #7352, #6775). A round of no series: its id hashes its contract (contracts.js roundId), so the id
// says it. A round of a series: its id is H(series_id || index) and hashes nothing else, so the id alone says nothing about the stake, the slots,
// the score floor or the clocks. Such a contract is the round's only when it is byte for byte what the series derives - and the series' template
// is known by ITS hash, whoever hands it: held here, or read from any seat (GET /series-template) - or what this seat holds under that round id.
import { encodeRoundContract, idBodyOf, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRoundCheck } from '../../arena-protocol/src/series.js';
import { parseSeriesLine } from '../../arena-protocol/src/series-line.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { textUpTo } from './peer-read.js';

const ofSeries = (c) => c.seriesId !== undefined && c.seriesId !== null;
const bodyHex = (c) => toHex(encodeRoundContract(idBodyOf(c)));

const names = new WeakMap();          // contract object -> its name; a decoded contract is never changed (Round.contractOf)
/**
 * WHAT A CACHE KEY MUST CARRY BESIDE THE ROUND ID: '' for a round of no series (its id says it all), else a hash of the contract's own bytes, less
 * the seats written in after the draw. Local to this node: never signed, sent or compared with another seat's.
 */
export function contractName(contract) {
  if (!ofSeries(contract)) return '';
  let n = names.get(contract);
  if (n === undefined) { n = toHex(taggedHash('ARENA/local/ContractName', encodeRoundContract(idBodyOf(contract)))); names.set(contract, n); }
  return n;
}

/** Is `contract` round `roundIndex` of the series `template` describes? The template's own cut is left out: it is one node's, not the series'. */
export function isRoundOf(contract, template) {
  const { seriesCutFrom: _cut, ...whole } = template; void _cut;
  const c = seriesRoundCheck(contract, [whole]);
  return c.ok ? { ok: true } : { ok: false, why: c.why };
}

/**
 * `held(rid)` -> the contract this seat holds under that id, or null; `template(series id hex)` -> the series' template this seat holds, or null;
 * `fetchTemplate(series id hex)` -> one read from the seats (templateReader), or null.
 * `here(contract, rid)` answers at once, `check(contract, rid)` also asks the seats: { ok: true }, { ok: false, why } - it is not the round's - or
 * { ok: undefined, why } - this seat cannot say, and nobody is judged on it.
 */
export function roundContractCheck({ held = () => null, template = () => null, fetchTemplate = async () => null } = {}) {
  function here(contract, rid) {
    if (!contract) return { ok: undefined, why: 'there is no contract to check' };
    let id; try { id = toHex(roundIdOf(contract)); } catch (e) { return { ok: false, why: `that contract has no round id: ${e.message}` }; }
    if (id !== toHex(rid)) return { ok: false, why: 'that contract is not the round it is handed for' };
    if (!ofSeries(contract)) return { ok: true };
    const t = template(toHex(contract.seriesId));
    if (t) return isRoundOf(contract, t);
    const mine = held(rid);
    if (mine) return bodyHex(mine) === bodyHex(contract) ? { ok: true } : { ok: false, why: 'that contract is not the one this seat holds for that round' };
    return { ok: undefined, why: `this seat holds neither that round nor its series ${toHex(contract.seriesId).slice(0, 16)}, so it cannot say whether that contract is the round's` };
  }
  async function check(contract, rid) {
    const said = here(contract, rid);
    if (said.ok !== undefined) return said;
    let t = null; try { t = await fetchTemplate(toHex(contract.seriesId)); } catch { t = null; }
    return t ? isRoundOf(contract, t) : said;
  }
  return { here, check };
}

// a line is a few KB: the bound of the other readers of the same door (series-pull.js PULL_LINE_BYTES)
const LINE_BYTES = 256 * 1024;
/**
 * A SERIES' TEMPLATE FROM THE SEATS: `seats()` their base urls, asked `atOnce` at a time, the next ones after `waveMs` or once those answered, until one line
 * hashes to the id asked for. ONE LIMIT FOR THE WHOLE ASK (`totalMs`): seats that hang keep nobody waiting longer, and do not keep the seats after
 * them from being asked. A template found is kept (`kept` of them, least recently asked out first); an id nobody answered is not asked for again for
 * `missMs`; one ask per id runs at a time and `asks` in all - past that an id is not asked for now, and not remembered as unknown.
 */
export function templateReader({ seats, fetchFn = fetch, atOnce = 8, waveMs = 500, totalMs = 6000, asks = 8, kept = 64, missMs = 60000, misses = 1024, now = Date.now }) {
  const have = new Map(), missed = new Map(), asking = new Map();
  const from = async (base, id, signal) => {
    const r = await fetchFn(`${String(base).replace(/(?<!\/)\/+$/, '')}/series-template?id=${id}`, { signal });
    if (!r.ok) throw new Error(`answered ${r.status}`);
    const t = parseSeriesLine((await textUpTo(r, LINE_BYTES)).trim());
    if (toHex(seriesId(t)) !== id) throw new Error('handed another series');
    return t;
  };
  const read = async (id) => {
    const all = [...new Set(seats())], stop = new AbortController(), timers = [];
    const after = (ms) => new Promise((res) => { timers.push(setTimeout(res, ms)); });
    let found = null, hit; const got = new Promise((res) => { hit = res; });
    const over = after(totalMs).then(() => { stop.abort(); return 'over'; }), tries = [];
    try {
      for (let i = 0; i < all.length && !found && !stop.signal.aborted; i += atOnce) {
        const wave = all.slice(i, i + atOnce).map((u) => from(u, id, stop.signal).then((t) => { found ||= t; hit(); }, () => {}));
        tries.push(...wave);
        await Promise.race([got, over, Promise.all(wave), after(waveMs)]);
      }
      if (!found) await Promise.race([got, over, Promise.all(tries)]);
      return found;
    } finally { for (const x of timers) clearTimeout(x); stop.abort(); }
  };
  const ask = async (id) => {
    let t = null; try { t = await read(id); } catch { t = null; }
    if (t) { have.set(id, t); if (have.size > kept) have.delete(have.keys().next().value); return t; }
    missed.delete(id); missed.set(id, now() + missMs); if (missed.size > misses) missed.delete(missed.keys().next().value);
    return null;
  };
  return async (idHex) => {
    const id = String(idHex).toLowerCase(), had = have.get(id);
    if (had) { have.delete(id); have.set(id, had); return had; }
    if ((missed.get(id) || 0) > now()) return null;
    if (!asking.has(id)) {
      if (asking.size >= asks) return null;
      asking.set(id, ask(id).finally(() => asking.delete(id)));
    }
    return asking.get(id);
  };
}
