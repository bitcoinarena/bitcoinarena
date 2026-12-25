#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HAS ANOTHER LINE CURED THIS ALREADY? Lists the commits on the other lines (integration/*, main, interim*, backlog/*, local or
// remote) that the base does not have and that touch a file, a function or a test, or name a card. Newest first, one line each:
// commit, date, card, branch, subject. Reads only this clone's refs (no network, no board), so fetch first.
//
//     node tools/known-cure.mjs [--base <ref>] <file> [<function>]     dkg.js   packages/arena-node/src/dkg.js deal
//     node tools/known-cure.mjs [--base <ref>] <function>              as the base defines it
//     node tools/known-cure.mjs [--base <ref>] <test file>             wf1489-q92-seat-gossip-1 - and the rest of its cures' cards
//     node tools/known-cure.mjs [--base <ref>] <card number>
//
// The base is HEAD unless named. Exit 0 with the list or "none"; exit 2 when the name is nowhere, so a typo is not read as "none".
// Merge commits are not listed: a cure that exists only in a merge's own resolution is not seen.
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';

const git = (args, input) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { input, maxBuffer: 1 << 29, stdio: ['pipe', 'pipe', 'pipe'] });
const lines = (args, input) => git(args, input).toString('utf8').split('\n').filter(Boolean);
const stop = (why) => { console.error(`known-cure: ${why}`); process.exit(2); };

// the other lines, in the order a commit's branch is named: a commit on several is named by the first
const LINE = /^refs\/(?:heads|remotes\/[^/]+)\/(integration\/.+|main|interim[^/]*|backlog\/.+)$/;
const RANK = ['integration/', 'main', 'interim', 'backlog/'];
const rankOf = (name) => RANK.findIndex((r) => name.startsWith(r));

/** The commits of the lines that `base` does not have: { sha, parents, authored, date, time, subject, body, files }. */
function commitsBeside(base) {
  const tips = lines(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes'])
    .map((l) => { const [sha, ref] = l.split(' '); return { sha, name: LINE.exec(ref)?.[1] }; })
    .filter((t) => t.name)
    .sort((a, b) => rankOf(a.name) - rankOf(b.name) || a.name.localeCompare(b.name));
  if (!tips.length) stop('this clone has no integration/, main, interim or backlog/ branch: fetch first');
  const log = git(['log', '--stdin', '--no-renames', '--raw', '--no-abbrev', '--format=%x01%H%x00%P%x00%at%x00%cs%x00%ct%x00%s%x00%b%x00'],
    `${tips.map((t) => t.sha).join('\n')}\n^${base}\n`).toString('utf8');
  const commits = new Map();
  for (const part of log.split('\x01').slice(1)) {
    const [sha, parents, authored, date, time, subject, body, raw] = part.split('\0');
    const files = raw.split('\n').filter((l) => l.startsWith(':')).map((l) => {
      const [meta, path] = l.split('\t');
      const [, , before, after] = meta.split(' ');
      return { path, before, after };
    });
    commits.set(sha, { sha, parents: parents.split(' '), authored, date, time: Number(time), subject, body, files });
  }
  for (const tip of tips) {
    const todo = [tip.sha];
    while (todo.length) {
      const c = commits.get(todo.pop());
      if (!c || c.branch) continue;
      c.branch = tip.name;
      todo.push(...c.parents);
    }
  }
  return [...commits.values()].filter((c) => c.parents.length < 2);
}

/** { blob id: its text } */
function textsOf(ids) {
  const want = [...new Set(ids)].filter((id) => !/^0+$/.test(id));
  const out = new Map();
  if (!want.length) return out;
  const all = git(['cat-file', '--batch'], `${want.join('\n')}\n`);
  let at = 0;
  for (const id of want) {
    const end = all.indexOf(10, at);
    const size = Number(all.toString('utf8', at, end).split(' ')[2]);
    if (!Number.isInteger(size)) { at = end + 1; continue; }   // "missing": a submodule's commit
    out.set(id, all.toString('utf8', end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return out;
}

/**
 * The text of every definition of `name` in `source`: a function, a method, or a const, let, var or property that holds one. Read by
 * the tree's indentation, not parsed: a definition ends before the next line indented no deeper, its own closing bracket included.
 */
function definitionsOf(source, name) {
  const n = name.replace(/\$/g, '\\$');
  const head = new RegExp(`^[ \\t]*(?:export\\s+)?(?:default\\s+)?(?:static\\s+)?(?:async\\s+)?(?:(?:function\\b\\s*\\*?|get\\s|set\\s|\\*)\\s*)?${n}\\s*\\(`);
  const held = new RegExp(`^[ \\t]*(?:export\\s+)?(?:(?:const|let|var)\\s+${n}\\s*=|${n}\\s*[:=]\\s*(?:async\\b|function\\b|\\())`);
  const rows = source.split('\n');
  const found = [];
  for (let i = 0; i < rows.length; i++) {
    let last = i;   // the line the parameters end on
    const h = head.exec(rows[i]);
    if (h) {
      // a definition's parameters are followed by its body; a call's are not
      let depth = 1, j = h[0].length;
      for (; last < rows.length && last < i + 40; last++, j = 0) {
        for (; j < rows[last].length && depth; j++) depth += rows[last][j] === '(' ? 1 : rows[last][j] === ')' ? -1 : 0;
        if (!depth) break;
      }
      if (depth || !/^\s*\{/.test(rows[last].slice(j))) continue;
    } else if (!held.test(rows[i])) continue;
    const indent = rows[i].search(/\S/);
    let end = last + 1;
    while (end < rows.length && (!rows[end].trim() || rows[end].search(/\S/) > indent)) end++;
    if (end < rows.length && rows[end].search(/\S/) === indent && /^\s*[}\])]/.test(rows[end])) end++;
    found.push(rows.slice(i, end).join('\n').trimEnd());
  }
  return found;
}

const lastFetch = () => {
  try { return statSync(lines(['rev-parse', '--git-path', 'FETCH_HEAD'])[0]).mtime.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'; } catch { return 'never here'; }
};
const cardOf = (subject) => (/kanban #(\d+)/i.exec(subject) || /#(\d+)/.exec(subject))?.[1];
const isTest = (path) => /\.test\.[cm]?js$/.test(path);
const isTestSide = (path) => isTest(path) || /(^|\/)test\//.test(path);
const named = (arg) => (path) => path === arg || ['', '.js', '.mjs', '.test.js', '.test.mjs'].some((ext) => path.endsWith(`/${arg}${ext}`));
const BUILT = /(^|\/)(dist|assets|lib|arena-ui)\//;

/** The base's source files that define `name`: where a bare function name is looked for. */
function definingFiles(base, name) {
  let hits = [];
  try { hits = lines(['grep', '-l', '-w', '-F', '-e', name, base, '--', '*.js', '*.mjs', '*.jsx']); } catch (e) { if (e.status !== 1) throw e; }
  const paths = hits.map((h) => h.slice(base.length + 1)).filter((p) => !BUILT.test(p));
  const ids = paths.length ? lines(['rev-parse', ...paths.map((p) => `${base}:${p}`)]) : [];
  const texts = textsOf(ids);
  return paths.filter((p, i) => definitionsOf(texts.get(ids[i]) || '', name).length);
}

function main(argv) {
  process.chdir(lines(['rev-parse', '--show-toplevel'])[0]);
  const args = [...argv];
  const at = args.indexOf('--base');
  const baseName = at < 0 ? 'HEAD' : args.splice(at, 2)[1];
  if (args.length < 1 || args.length > 2) stop('usage: known-cure.mjs [--base <ref>] <file | function | test file | card number> [<function of the file>]');
  let base;
  try { base = lines(['rev-parse', '--verify', `${baseName}^{commit}`])[0]; } catch { stop(`no commit ${baseName}`); }
  const commits = commitsBeside(base);

  let [what, fn] = args;
  if (!fn && /^[^:]+:[A-Za-z_$][\w$]*$/.test(what)) [what, fn] = what.split(':');
  const found = new Map();   // commit -> true when it is listed only as the same card as a commit that touched the test
  const card = !fn && /^#?(\d+)$/.exec(what)?.[1];
  if (card) {
    const says = new RegExp(`#${card}(?!\\d)`);
    for (const c of commits) if (says.test(c.subject) || says.test(c.body)) found.set(c, false);
  } else {
    let inPath = named(what);
    if (!fn && /^[A-Za-z_$][\w$]*$/.test(what)) {
      const files = new Set(definingFiles(base, what));
      if (files.size) { fn = what; inPath = (p) => files.has(p); }
    }
    const touched = commits.flatMap((c) => c.files.filter((f) => inPath(f.path)).map((f) => ({ c, ...f })));
    const known = touched.length || lines(['ls-tree', '-r', '--name-only', base]).some(inPath);
    if (!known) stop(`no file or function ${what} in ${baseName} or on another line`);
    if (!fn) {
      for (const t of touched) found.set(t.c, false);
      // A test's cure may be more commits than the ones that touched it: the rest of the card, when the commit cured code too
      const cured = touched.filter((t) => isTest(t.path) && t.c.files.some((f) => !isTestSide(f.path)));
      const cards = new Set(cured.map((t) => cardOf(t.c.subject)).filter(Boolean));
      for (const c of commits) if (!found.has(c) && cards.has(cardOf(c.subject))) found.set(c, true);
    } else {
      const texts = textsOf(touched.flatMap((t) => [t.before, t.after]));
      const body = (id) => definitionsOf(texts.get(id) || '', fn).join('\n');
      let seen = false;
      for (const t of touched) {
        const before = body(t.before), after = body(t.after);
        seen ||= !!(before || after);
        if (before !== after) found.set(t.c, false);
      }
      const inBase = () => lines(['ls-tree', '-r', '--name-only', base]).filter(inPath)
        .some((p) => definitionsOf(git(['cat-file', 'blob', `${base}:${p}`]).toString('utf8'), fn).length);
      if (!seen && !inBase()) stop(`no function ${fn} in ${what}`);
    }
  }

  // a commit cherry-picked or rebased onto several branches is one cure: listed once, under the first line that has it
  const once = new Map();
  for (const c of [...found.keys()].sort((a, b) => rankOf(a.branch) - rankOf(b.branch) || b.time - a.time)) {
    const key = `${c.authored} ${c.subject}`;
    if (!once.has(key)) once.set(key, c);
  }
  const list = [...once.values()].sort((a, b) => b.time - a.time);
  if (!list.length) {
    console.error(`known-cure: "none" is no proof. Not seen: a cure made only in a merge, a branch that is no integration/, main, interim or backlog/ line, and what came after the last fetch in this worktree (${lastFetch()})`);
    return console.log('none');
  }
  for (const c of list) {
    console.log(`${c.sha.slice(0, 10)} ${c.date} ${cardOf(c.subject) ? `#${cardOf(c.subject)}` : '-'} ${c.branch} ${c.subject}${found.get(c) ? ' (same card)' : ''}`);
  }
}

main(process.argv.slice(2));
