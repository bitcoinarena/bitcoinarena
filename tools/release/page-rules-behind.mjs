#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A RULE THE SEATS HAVE AND THE PAGE LACKS STOPS A PAGE SWAP (kanban #5963): the page made a stake the seats then refused (#5866), and the
// swap had compared protocol numbers and game versions only, never the rule files both sides share.
//
//     node tools/release/page-rules-behind.mjs --page <commit> --seats <commit> [--accept <file>]
//
// Reads the git repository of the current folder and writes nothing. Judged: every file of packages/arena-protocol/src the page takes in,
// found by following the relative imports from packages/arena-client/src at the page's commit. Such a file counts when the seats' file has
// lines the page's lacks and a commit of the seats that the page does not contain brought a change to it: one whose patch for that file the
// page has not taken over either, or a merge that wrote lines of its own into it. A page that is only ahead stops nothing.
// Not judged: arena-client/src itself (the number of differing files is printed), and a rule both histories hold that one side undid.
// Accept file: one line per file, "<path> <the seats' blob hash> <a reason with its card, #n>"; empty lines and lines from # are comments.
// The hash is printed with each file, so a later change of the seats' file asks again.
// Exit: 0 nothing lacks that is not accepted, 1 something does, 2 it could not be judged.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { parseArgs } from 'node:util';

const RULES = 'packages/arena-protocol/src/', CLIENT = 'packages/arena-client/src/';
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.\.?\/[^'"]+)['"]/g;
const DIFF = ['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color'];

const git = (args, input) => execFileSync('git', ['--no-optional-locks', '--no-replace-objects', ...args], { encoding: 'utf8', input, maxBuffer: 1 << 28 });

function commitOf(name, value) {
  if (!value) throw new Error(`name --${name} <commit>`);
  try { return git(['rev-parse', '--verify', '--quiet', `${value}^{commit}`]).trim(); } catch { throw new Error(`--${name}: no such commit: ${value}`); }
}

/** { path: blob hash } of a commit's files. */
const filesOf = (commit) => new Map(git(['ls-tree', '-r', '-z', '--full-tree', commit]).split('\0').filter(Boolean).map((entry) => {
  const tab = entry.indexOf('\t');
  return [entry.slice(tab + 1), entry.slice(0, tab).split(' ')[2]];
}));

/** The rule files the page takes in: what its client sources import, and what that imports. */
function takenIn(page, files) {
  const seen = new Set([...files.keys()].filter((path) => path.startsWith(CLIENT)));
  for (const path of seen) {   // a set being walked also visits what is added to it
    if (!/\.[cm]?js$/.test(path)) continue;
    for (const [, to] of git(['cat-file', 'blob', files.get(path)]).matchAll(IMPORT)) {
      const next = posix.join(posix.dirname(path), to);
      if (files.has(next)) seen.add(next);
    }
  }
  const rules = [...seen].filter((path) => path.startsWith(RULES)).sort();
  if (!rules.length) throw new Error(`the sources in ${CLIENT} at ${page} take in no file of ${RULES}: nothing to judge`);
  return rules;
}

/** Whether the second blob has a line, other than an empty one, that the first lacks. */
const adds = (from, to) => git(['diff', ...DIFF, from, to]).split(/^@@/m).slice(1).some((hunk) => /^\+.*\S/m.test(hunk));

/** The seats' commits that changed the file and whose change the page does not have. */
function lacking(file, page, seats) {
  const log = (range, ...more) => git(['log', '--full-history', '--pretty=medium', '-p', ...DIFF, ...more, range, '--', `:(top)${file}`]);
  const patches = (range) => git(['patch-id', '--stable'], log(range, '--no-merges')).split('\n').filter(Boolean).map((line) => line.split(' '));
  const onPage = new Set(patches(`${seats}..${page}`).map(([id]) => id));
  const own = patches(`${page}..${seats}`).filter(([id]) => !onPage.has(id)).map(([, commit]) => commit);
  // a merge has no patch of its own, only the lines that are in neither parent
  const merges = log(`${page}..${seats}`, '--merges', '--cc').split(/^(?=commit [0-9a-f]{40})/m).filter((part) => /^@@@/m.test(part)).map((part) => part.slice(7, 47));
  return [...own, ...merges];
}

function accepted(path) {
  const list = new Map();
  if (path === undefined) return list;
  for (const [i, line] of readFileSync(path, 'utf8').split('\n').entries()) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const [, file, blob, reason] = /^(\S+)\s+([0-9a-f]{40})\s+(.*#\d+.*)$/.exec(text) ?? [];
    if (!file) throw new Error(`${path}:${i + 1}: wants "<file> <seats' blob hash> <a reason with its card>"`);
    list.set(`${file} ${blob}`, reason);
  }
  return list;
}

function main() {
  const { values } = parseArgs({ options: { page: { type: 'string' }, seats: { type: 'string' }, accept: { type: 'string' } } });
  const page = commitOf('page', values.page), seats = commitOf('seats', values.seats), list = accepted(values.accept);
  const ofPage = filesOf(page), ofSeats = filesOf(seats);
  let behind = 0, taken = 0;
  for (const file of takenIn(page, ofPage)) {
    const from = ofPage.get(file), to = ofSeats.get(file);
    if (!to || to === from || !adds(from, to)) continue;
    const commits = lacking(file, page, seats);
    if (!commits.length) continue;
    console.log(`${file}  seats' blob ${to}`);
    for (const commit of commits) console.log(`  ${git(['log', '-1', '--format=%h %s', commit]).trim()}`);
    const reason = list.get(`${file} ${to}`);
    if (reason) { taken++; console.log(`  accepted: ${reason}`); } else behind++;
  }
  const client = git(['diff', ...DIFF, '--name-only', page, seats, '--', `:(top)${CLIENT}`]).split('\n').filter(Boolean).length;
  console.log(`${CLIENT.slice('packages/'.length, -1)}: ${client} file${client === 1 ? ' differs' : 's differ'} (not judged)`);
  console.log(`page ${page.slice(0, 10)} against seats ${seats.slice(0, 10)}: ${behind} rule file${behind === 1 ? '' : 's'} behind the seats, ${taken} accepted`);
  process.exitCode = behind ? 1 : 0;
}

try { main(); } catch (e) { console.error(`page-rules-behind: ${e.message}`); process.exitCode = 2; }
