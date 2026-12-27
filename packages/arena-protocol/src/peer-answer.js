// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ANOTHER NODE'S ANSWER, ITS TYPES CHECKED WHERE IT ARRIVES (kanban #6739, the group of #6135): a row is an object, a field
// can be read as text, and nothing is nested deeper than PEER_DEPTH.
// What an honest node sends is handed on as it was; nothing signed or hashed changes. Shared by the node and the services.

export const PEER_DEPTH = 64;

/** `answer` (parsed JSON) with no "toString" / "valueOf" of its own left in it; throws where it is nested deeper than PEER_DEPTH. */
export function readableAsText(answer) {
  const open = [[answer, 0]];
  while (open.length) {
    const [v, depth] = open.pop();
    if (!v || typeof v !== 'object') continue;
    if (depth > PEER_DEPTH) throw new Error('an answer nested deeper than a node sends');
    if (!Array.isArray(v)) for (const name of ['toString', 'valueOf']) if (Object.hasOwn(v, name)) Reflect.deleteProperty(v, name);
    for (const inner of Object.values(v)) if (inner && typeof inner === 'object') open.push([inner, depth + 1]);
  }
  return answer;
}

/** Is `x` a plain object, as a row or an answer of a node is? */
export const isPeerRow = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

/** One node's answer: a plain object, readable as text - or null, as a node that did not answer. */
export function peerAnswer(answer) {
  if (!isPeerRow(answer)) return null;
  try { return readableAsText(answer); } catch { return null; }
}

/** A list out of a node's answer: its plain objects; anything else in it, or no list at all, counts as absent. */
export const peerRows = (list) => (Array.isArray(list) ? list.filter(isPeerRow) : []);
