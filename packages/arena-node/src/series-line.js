// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE SERIES A LINE: the protocol's (arena-protocol/src/series-line.js, - a page reads a series template too).
export { parseSeriesLine, readSeriesLines, seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { fromHex, taggedHash } from '../../arena-protocol/src/hash.js';

// WHAT THE SERIES CREATOR SIGNS ON AN ANNOUNCEMENT OF A GRID BELOW VERSION 40 (kanban #3767): the 32-byte series id and the 32-byte
// publication txid in display order. A version-40 grid carries its publication proof instead (series.js seriesPublicationMessage)
export function expectedAnnounceMessage(seriesIdBytes, txidHex) {
  const m = new Uint8Array(64); m.set(seriesIdBytes, 0); m.set(fromHex(txidHex), 32);
  return taggedHash('ARENA/v1/ExpectedAnnouncement', m);
}
