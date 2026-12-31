// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RESERVE KEY THE ARBITER PAYS (kanban #8032): the first key used for a paying federation is kept in the tool's state; a key the
// operator set (ARENA_LIQ_PAY_RESERVE_KEY) stands in its place. Paid is only the key the seats name AND this tool holds: else the pass waits.
const KEY = /^0[23][0-9a-f]{64}$/;
const FEDERATION = /^[0-9a-f]{64}$/;
const lower = (x) => String(x || '').toLowerCase();

/** ARENA_LIQ_PAY_RESERVE_KEY: `<key>` (of `into`, ARENA_LIQ_PAY_FEDERATION) or `<federation hex>=<key>`, comma separated. Throws on a wrong form. */
export function setReserveKeys(text, into = '') {
  const out = {};
  for (const part of lower(text).split(',').map((x) => x.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    const fed = eq < 0 ? lower(into) : part.slice(0, eq).trim(), key = part.slice(eq + 1).trim();
    if (!FEDERATION.test(fed) || !KEY.test(key) || out[fed]) {
      throw new Error(`ARENA_LIQ_PAY_RESERVE_KEY: "${part.slice(0, 80)}" is not <66 hex key> (with ARENA_LIQ_PAY_FEDERATION) or <federation hex>=<66 hex key>, one per federation`);
    }
    out[fed] = key;
  }
  return out;
}

/** { key } to pay `federation`'s reserve rest to, or { why } to wait. `named`: the key the seats named; `kept`: { federation: key }, kept by `keep`. */
export function reservePayee({ federation, named, set = {}, kept, keep = () => {} }) {
  const fid = lower(federation), key = lower(named);
  if (!key) return { why: `no reserve key named for federation ${fid.slice(0, 16)}` };
  const held = set[fid] || kept[fid];
  if (held && held !== key) {
    return { why: `reserve key of federation ${fid.slice(0, 16)}: the seats name ${key.slice(0, 12)}, this tool has ${held.slice(0, 12)} (${set[fid] ? 'set' : 'kept'}): `
      + 'nothing is paid to it until ARENA_LIQ_PAY_RESERVE_KEY names the key to pay' };
  }
  if (kept[fid] !== key) { kept[fid] = key; keep(); }
  return { key: named };
}
