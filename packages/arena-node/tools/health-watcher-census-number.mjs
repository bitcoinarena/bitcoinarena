// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE HEALTH WATCHER'S "DO OUR SEATS HAVE ONE EPOCH FOR THE CENSUS KEY'S PROOFS" CHECK (kanban #7945). Every seat shows its ARENA_REQUIRE_CENSUS_DEAL_PROOF on GET /census-key. A seat
 * with another number or with none costs a census key in that epoch, so it is said days before; and a seat that sits an epoch out says so itself. All seats with none: nothing to say.
 */
import { shownNumber } from '../src/census-key-form-watch.js';

export async function gatherCensusNumbers(io, f) {
  const out = [], up = f.seats.filter((s) => s.ok);
  for (let i = 0; i < up.length; i += 4) {
    await Promise.all(up.slice(i, i + 4).map(async (s) => {
      const a = await io.get(s.base, '/census-key', 15000);
      if (!a.ok || shownNumber(a.body) === null) return;
      const said = a.body.dealProof || {};
      out.push({ base: s.base, number: shownNumber(a.body), unread: said.unread === true, sitsOut: Number.isInteger(said.sitsOut) && a.body.run === null && said.form === null ? said.sitsOut : null });
    }));
  }
  return out.sort((a, b) => (a.base < b.base ? -1 : 1));
}

export function censusNumberProblems(f, { problems, seatName, streak, confirm }) {
  const rows = f.censusNumbers || [], numbers = [...new Set(rows.map((r) => r.number))];
  const mixed = numbers.length > 1, unread = rows.filter((r) => r.unread), out = rows.filter((r) => r.sitsOut !== null);
  const n = streak('census-number', mixed || unread.length > 0);
  if (mixed || unread.length) {
    const by = numbers.map((x) => `${x === 'none' ? 'NO NUMBER (missing)' : `number ${x}`}: ${rows.filter((r) => r.number === x).map((r) => seatName(r.base)).join(', ')}`);
    problems.push({ key: 'census-number', ticket: '7945', title: mixed ? 'the seats have different or missing ARENA_REQUIRE_CENSUS_DEAL_PROOF numbers' : 'a seat\'s ARENA_REQUIRE_CENSUS_DEAL_PROOF is no number',
      lines: [...by, ...(unread.length ? [`not readable at: ${unread.map((r) => seatName(r.base)).join(', ')}`] : [])], tried: ['nothing (read-only)'],
      needs: 'the same number at every seat before that epoch, or it can end with no census key', alert: n >= confirm });
  }
  if (out.length) problems.push({ key: 'census-sits-out', ticket: '7945', title: `${out.length} seat${out.length === 1 ? '' : 's'} take no part in this epoch's census key`,
    lines: out.map((r) => `${seatName(r.base)}: epoch ${r.sitsOut}`), tried: ['nothing (read-only)'], needs: 'nothing if it is one or two: they join at the next epoch; more can cost this epoch\'s key', alert: true });
}
