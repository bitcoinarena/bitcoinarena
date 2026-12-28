// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Five faults players once saw, each put back into a private copy of the page. A change of the page that moves one of these places is said, never skipped.
const swap = (from, to) => (page) => {
  if (page.split(from).length !== 2) throw new Error(`the fault's place is there ${page.split(from).length - 1} times: ${from.slice(0, 80)}`);
  return page.replace(from, () => to);
};
const cut = (from, until) => (page) => {
  const a = page.indexOf(from), b = page.indexOf(until, a);
  if (a < 0 || b < 0 || page.indexOf(from, a + 1) >= 0) throw new Error(`the fault's place is gone: ${from.slice(0, 80)}`);
  return page.slice(0, a) + page.slice(b);
};

export const FAULTS = {
  703: { was: 'the wallet bar runs out of a phone\'s screen', plant: swap('@media (max-width: 560px) { #arena-wb-deposit .word, #arena-wb-withdraw .word { display: none; } }', '') },
  350: { was: 'a tap on Deposit shows nothing while the wallet opens', plant: swap("const waitBox = which === 'deposit' ? depositWait(", "const waitBox = which === 'never' ? depositWait(") },
  472: { was: 'a short wallet is asked for its deposit only after a silent seat ran out', plant: cut('      if (pays && !coveredElsewhere && !window.ARENA_POCKET && ARENACLIENT.roundLocks(named.round) && ARENACLIENT.earlyDepositOffer', '      // THE ROUND\'S DONATION SET FIRST') },
  5130: { was: 'a lobby without an open round is empty', plant: swap('let shown = null, tapped = null, autoDone = false;', "let shown = '', tapped = null, autoDone = false;") },
  6058: { was: 'in a game\'s lobby the deposit window has no place', plant: swap("if (!el) { el = document.createElement('div'); el.id = 'arena-deposit'; document.body.appendChild(el); }", '') },
};
