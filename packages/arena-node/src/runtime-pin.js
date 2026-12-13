// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RUNTIME IS PART OF THE DETERMINISM CONTRACT (kanban #4221, #1489 q91-game-hosting-1, ruling #4446 (a)): a core can read its runtime without
// reading a property (V8's own error texts: 2n ** -1n says 'undefined must be positive' on V8 13.6, 'Exponent must be positive' on 14.x), so
// seats on Node 24.22.3 and Node 25 signed opposite head-to-head verdicts past the #3358 lockdown. A seat whose Node or V8 is not the release's
// (tools/release/build-release.sh NODE_VER, and the V8 it carries) ABSTAINS from every signed core answer - decide, replay, runTicks: it signs
// neither a result nor VOID for them, and says so (GET /roles `runtime`). Everything else it does goes on.
export const PINNED_NODE = '24.24.0';
export const PINNED_V8 = '13.6';
// kanban #4847 (prepub D-02): the release moved to the 2026-12-07 security release 24.24.0 (TLS renegotiation, IPv6 server identity, PEM, http2).
// It carries the same V8 (13.6.233.17) as 24.22.3, so a seat still on 24.22.3 sees the same language and keeps signing until it updates -
// a mixed committee does not split on this bump. Only exact releases with the pinned V8 are listed here.
export const SIGNING_NODES = Object.freeze([PINNED_NODE, '24.22.3']);
// kanban #4539 (wf20 c0-game-play-1): the Unicode data is part of the runtime too. A core reads it without any property - /\p{L}/u on a
// newly assigned code point, /iu case folding, normalize(), non-ASCII toUpperCase - and the same Node/V8 built with system ICU (Homebrew
// node@24, distro packages) carries an older one, so official-build and system-ICU seats signed opposite answers. The release's Node
// (nodejs.org 24.22.3: ICU 78.3, Unicode 17.0) is full-icu; a seat whose Unicode version is not 17.0, whose ICU major is not 78, or whose
// build has no ICU at all (--without-intl, small-icu) abstains like one off the pinned Node/V8. The ICU major (not the exact minor) is pinned
// so a security release that bumps 78.x keeps its seats signing; the character data the language reads is Unicode's, pinned exactly.
export const PINNED_UNICODE = '17.0';
export const PINNED_ICU_MAJOR = '78';
let versions = process.versions;
/** Tests only: the versions this process is read as having (null: the real ones). */
export function runtimeVersionsForTest(v) { versions = v || process.versions; }
/** Null on the release's runtime; else why this seat signs no core answer. */
export function coreAnswersRefused() {
  const node = String(versions.node || ''), v8 = String(versions.v8 || '');
  const icu = String(versions.icu || ''), unicode = String(versions.unicode || '');
  if (SIGNING_NODES.includes(node) && (v8 === PINNED_V8 || v8.startsWith(`${PINNED_V8}.`))) {
    if (unicode === PINNED_UNICODE && icu.split('.')[0] === PINNED_ICU_MAJOR && !icuSmall()) return null;
    return `this node runs Node ${node} with ICU ${icu || 'none'} (Unicode ${unicode || 'none'}${icuSmall() ? ', small-icu' : ''}); the release's Node carries full ICU ${PINNED_ICU_MAJOR}.x (Unicode ${PINNED_UNICODE}) - core answers are not signed; reinstall or update to use the bundled runtime (kanban #4539)`;
  }
  return `this node runs Node ${node} (V8 ${v8.split('-')[0]}); the release runs ${PINNED_NODE} (V8 ${PINNED_V8}) - core answers are not signed; reinstall or update to use the bundled runtime (kanban #4221)`;
}
// kanban #4539: a small-icu build carries only English locale data; the release's is full-icu.
function icuSmall() { return versions === process.versions && String(process.config?.variables?.icu_small) === 'true'; }
/** What GET /roles says of this seat's runtime. */
export function runtimeSaid() {
  const why = coreAnswersRefused();
  return { node: String(versions.node || ''), v8: String(versions.v8 || ''), icu: String(versions.icu || ''), unicode: String(versions.unicode || ''), pinned: { node: PINNED_NODE, v8: PINNED_V8, icu: `${PINNED_ICU_MAJOR}.x`, unicode: PINNED_UNICODE }, coreAnswers: why ? 'not signed' : 'signed', ...(why ? { why } : {}) };
}
