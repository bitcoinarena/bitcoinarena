// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ONE READER OF A RELEASE'S OUTER SHA256SUMS (kanban #5041): the installer, the updater, the node and the release tools
// each read this file, and they disagreed on a repeated name (first match against last match). Here, so that a node tree
// without the installer still loads it (server.js treats the installer as optional), and with no Node API in it.

const SUMS_LINE = /^([0-9a-f]{64}) [ *]([^\s/\\\x00-\x1f\x7f]+)$/;

/**
 * Parse an outer SHA256SUMS file (`<64 lowercase hex>  <name>` or `<64 lowercase hex> *<name>`) into Map<name, hash>.
 * Returns null if any line is malformed, contains whitespace or path separators in the name, uses "."/"..", or repeats
 * a file name. Accepts a string or any byte view (a Buffer is one); a leading byte-order mark is kept, so it makes the first line malformed.
 */
export function parseSums(sums) {
  if (sums == null) return null;
  const text = typeof sums === 'string' ? sums
    : ArrayBuffer.isView(sums) ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(sums)
      : null;
  if (text === null) return null;
  const m = new Map();
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const raw of lines) {
    const l = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const x = SUMS_LINE.exec(l);
    if (!x || x[2] === '.' || x[2] === '..' || m.has(x[2])) return null;
    m.set(x[2], x[1]);
  }
  return m;
}

/** The SHA-256 a valid outer SHA256SUMS names for `name`, or null when missing, malformed, or repeated. */
export function sumsHashOf(sums, name) {
  const m = parseSums(sums);
  return m && typeof name === 'string' ? (m.get(name) ?? null) : null;
}
