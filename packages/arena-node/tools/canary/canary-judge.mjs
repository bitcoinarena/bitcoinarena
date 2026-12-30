// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7007: did the canary's round get played (pure)? A FORFEIT is a stake lost for not playing and a VOID is a round that was not: neither counts.
export function canaryPlayed({ signed = null, pay = '', isVoid = false }) {
  const forfeit = /FORFEIT/.test(String(pay || '')) || /FORFEIT/.test(String((signed && signed.word) || ''));
  const played = !isVoid && !forfeit && !!((signed && /^(WON|LOST|DRAW)$/.test(signed.word)) || /DELIVERED|FAILED/.test(String(pay || '')));
  return { played, forfeit, word: played ? 'PLAYED' : 'LOAD ONLY' };
}
