// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// What affected-record.mjs and affected-tests.mjs share (kanban #7569): the suites CI runs, and the outline of a source file. A record and a
// diff name a function the same way only because both take the name from outline().
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const acorn = createRequire(new URL('../packages/arena-node/package.json', import.meta.url))('acorn');

/** The test suites: every file of <package>/test with this ending, run with these node flags. ci.yml runs the first six; the other three
 *  it does not, and a selection names them all the same, so none is skipped unseen. */
export const SUITES = [
  { dir: 'packages/arena-node', ext: /\.test\.js$/, flags: ['--experimental-test-module-mocks'] },
  { dir: 'packages/arena-client', ext: /\.test\.js$/, flags: [] },
  { dir: 'packages/arena-protocol', ext: /\.test\.js$/, flags: [] },
  { dir: 'packages/arena-installer', ext: /\.test\.js$/, flags: [] },
  { dir: 'packages/arena-web', ext: /\.test\.m?js$/, flags: [] },
  { dir: 'packages/orange-pill-run', ext: /\.test\.js$/, flags: [] },
  { dir: 'packages/arena-attestor', ext: /\.test\.js$/, flags: [] },
  { dir: 'packages/arena-donor', ext: /\.test\.js$/, flags: [] },
  { dir: 'packages/arena-sdk', ext: /\.test\.js$/, flags: [] },
];

const TEST_NAME = /\.(test|spec)\.[cm]?[jt]sx?$/;
/** Files named like tests that are none: tests kept as a reference, and the files test-tmp.mjs's own test runs. */
const NOT_RUN = /(^|\/)retired-[^/]*\/|^tools\/test-tmp-fixtures\//;
/** The tracked files named like a test that no suite runs: a selection would never run one, so it is an error to have any. */
export const orphans = (files) => files.filter((p) => TEST_NAME.test(p) && !NOT_RUN.test(p) && !suiteOf(p));

export function suiteOf(path) {
  return SUITES.find((s) => path.startsWith(`${s.dir}/test/`) && s.ext.test(path) && !path.slice(s.dir.length + 6).includes('/'));
}

export const isJs = (path) => /\.[cm]?js$/.test(path);
/** A function's own name, without the classes and functions around it. */
export const bareName = (key) => key.slice(key.lastIndexOf('>') + 1).replace(/^(get|set) /, '');

const isFunction = (n) => n?.type === 'FunctionDeclaration' || n?.type === 'FunctionExpression' || n?.type === 'ArrowFunctionExpression';

function children(node) {
  const out = [];
  for (const k in node) {
    const v = node[k];
    if (Array.isArray(v)) { for (const x of v) if (typeof x?.type === 'string') out.push(x); } else if (typeof v?.type === 'string') out.push(v);
  }
  return out;
}

/** A top-level initializer that only builds a value: loading the module does nothing a test could see but the value. */
function inert(n) {
  if (!n || isFunction(n)) return true;
  switch (n.type) {
    case 'Literal': case 'Identifier': return true;
    case 'MemberExpression': return inert(n.object) && (!n.computed || inert(n.property));
    case 'TemplateLiteral': return n.expressions.every(inert);
    case 'ArrayExpression': return n.elements.every(inert);
    case 'ObjectExpression': return n.properties.every((p) => p.type === 'Property' && (!p.computed || inert(p.key)) && inert(p.value));
    case 'UnaryExpression': return inert(n.argument);
    case 'BinaryExpression': case 'LogicalExpression': return inert(n.left) && inert(n.right);
    case 'ConditionalExpression': return inert(n.test) && inert(n.consequent) && inert(n.alternate);
    case 'ClassExpression': return inertClass(n);
    case 'NewExpression': return ['Set', 'Map'].includes(n.callee.name) && n.arguments.every(inert);
    case 'CallExpression': return n.callee.object?.name === 'Object' && n.callee.property?.name === 'freeze' && n.arguments.every(inert);
    default: return false;
  }
}
const inertClass = (c) => inert(c.superClass) && c.body.body.every((m) => m.type === 'MethodDefinition' || (m.type === 'PropertyDefinition' && (!m.static || inert(m.value))));

function declared(pattern, out = []) {
  if (!pattern) return out;
  if (pattern.type === 'Identifier') out.push(pattern.name);
  else if (pattern.type === 'ObjectPattern') for (const p of pattern.properties) declared(p.value ?? p.argument, out);
  else if (pattern.type === 'ArrayPattern') for (const e of pattern.elements) declared(e, out);
  else if (pattern.type === 'AssignmentPattern') declared(pattern.left, out);
  else if (pattern.type === 'RestElement') declared(pattern.argument, out);
  return out;
}

const moduleName = (n) => n?.name ?? n?.value;

/** What a top-level statement is: the names it declares, imports or exports, and whether running it can do more than make a value. */
function topStatement(node) {
  const s = { kind: 'effect', names: [], exported: [], imports: [], from: node.source?.value };
  let d = node;
  if (node.type === 'ImportDeclaration') {
    s.kind = 'import';
    for (const sp of node.specifiers) {
      s.imports.push({ local: sp.local.name, imported: sp.type === 'ImportDefaultSpecifier' ? 'default' : sp.type === 'ImportNamespaceSpecifier' ? '*' : moduleName(sp.imported) });
    }
    return s;
  }
  if (node.type === 'ExportAllDeclaration') { s.kind = 'reexport'; s.exported = [node.exported ? moduleName(node.exported) : '*']; return s; }
  if (node.type === 'ExportNamedDeclaration') {
    if (!node.declaration) {
      s.kind = node.source ? 'reexport' : 'export';
      s.exported = node.specifiers.map((sp) => moduleName(sp.exported));
      s.names = node.specifiers.map((sp) => moduleName(sp.local));
      return s;
    }
    d = node.declaration;
  }
  if (node.type === 'ExportDefaultDeclaration') d = node.declaration;
  if (d.type === 'FunctionDeclaration') { s.kind = 'function'; s.names = [d.id?.name ?? 'default']; }
  else if (d.type === 'VariableDeclaration') { s.kind = d.declarations.every((v) => inert(v.init)) ? 'value' : 'effect'; s.names = d.declarations.flatMap((v) => declared(v.id)); }
  else if (d.type === 'ClassDeclaration') { s.kind = inertClass(d) ? 'value' : 'effect'; s.names = [d.id?.name ?? 'default']; }
  else if (node.type === 'ExportDefaultDeclaration' && inert(d)) s.kind = 'value';
  if (node.type === 'ExportDefaultDeclaration') s.exported = ['default'];
  else if (node.type === 'ExportNamedDeclaration') s.exported = s.names;
  return s;
}

function parse(source) {
  const tokens = [];
  for (const sourceType of ['module', 'script']) {
    tokens.length = 0;
    try { return { ast: acorn.parse(source, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true, onToken: tokens }), tokens }; } catch {}
  }
  return { ast: null, tokens };
}

/**
 * A source file as named functions and top-level statements. A function's key is its name with the named functions and classes around it
 * ("serve>route", "Pool>take"); an anonymous function is part of the nearest named one around it, or of the module.
 *
 * fns: every function node { key, start, end, named } (key '' for module code), for matching V8's ranges.
 * keys: Map key -> { text: its own tokens (no comments), refs: names it mentions, member: called through an object }.
 * top: the top-level statements, each { kind, names, exported, imports, from, text, refs } - text and refs without the named functions.
 * dynamic: the module paths of its import() calls.
 *
 * Returns null for a file acorn cannot read.
 */
export function outline(source) {
  const { ast, tokens } = parse(source);
  if (!ast) return null;

  const fns = [], keys = new Map(), ranges = [], dynamic = [];
  const top = ast.body.map((node) => ({ ...topStatement(node), start: node.start, end: node.end, text: '', refs: new Set() }));
  const entry = (key) => keys.get(key) ?? keys.set(key, { text: '', refs: new Set(), member: false }).get(key);
  let statement = null;

  function walk(node, parent, prefix, owner) {
    if (node.type === 'Identifier' || node.type === 'PrivateIdentifier') (owner ? keys.get(owner).refs : statement.refs).add(node.name);
    if (node.type === 'ImportExpression' && typeof node.source.value === 'string') dynamic.push(node.source.value);
    if ((node.type === 'ClassDeclaration' || node.type === 'ClassExpression') && node.id) prefix = `${prefix}${node.id.name}>`;
    if (isFunction(node)) {
      let name = null, start = node.start, member = false;
      const p = parent;
      if (p?.type === 'MethodDefinition' || (p?.type === 'Property' && p.value === node) || (p?.type === 'PropertyDefinition' && p.value === node)) {
        name = p.key.name ?? (p.key.type === 'PrivateIdentifier' ? p.key.name : source.slice(p.key.start, p.key.end));
        if (p.kind === 'get' || p.kind === 'set') name = `${p.kind} ${name}`;
        start = p.start;
        member = true;
      } else if (p?.type === 'VariableDeclarator' && p.init === node) name = p.id.name ?? null;
      else if (p?.type === 'AssignmentExpression' && p.right === node) {
        name = p.left.name ?? p.left.property?.name ?? source.slice(p.left.property?.start ?? p.left.start, p.left.property?.end ?? p.left.end);
        member = p.left.type === 'MemberExpression';
      } else if (node.id) name = node.id.name;
      else if (p?.type === 'ExportDefaultDeclaration') name = 'default';
      if (name !== null) {
        owner = prefix + name;
        prefix = `${owner}>`;
        const e = entry(owner);
        e.member ||= member;
        ranges.push({ start, end: node.end, key: owner });
      }
      fns.push({ key: owner, start, end: node.end, named: name !== null });
    }
    // the name a table or a class gives its own entry is not a mention of it
    const defines = (node.type === 'MethodDefinition' || node.type === 'PropertyDefinition' || (node.type === 'Property' && parent?.type === 'ObjectExpression' && !node.shorthand)) && !node.computed;
    for (const c of children(node)) if (!(defines && c === node.key)) walk(c, node, prefix, owner);
  }
  ast.body.forEach((node, i) => { statement = top[i]; walk(node, null, '', ''); });

  // each token belongs to the innermost named function around it, else to its top-level statement
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const open = [];
  let r = 0, s = 0;
  for (const t of tokens) {
    if (t.start === t.end) continue;
    while (r < ranges.length && ranges[r].start <= t.start) open.push(ranges[r++]);
    while (open.length && open.at(-1).end <= t.start) open.pop();
    while (s < top.length - 1 && top[s].end <= t.start) s++;
    const word = `${source.slice(t.start, t.end)} `;
    if (open.length) keys.get(open.at(-1).key).text += word;
    else if (top.length) top[s].text += word;
  }
  return { fns, keys, top, dynamic };
}

/** The key of the outlined function V8 reported at [start, end): the one that ends there and starts nearest. */
export function keyOfRange(byEnd, start, end) {
  let best = null;
  for (const f of byEnd.get(end) ?? []) if (!best || Math.abs(f.start - start) < Math.abs(best.start - start)) best = f;
  return best && Math.abs(best.start - start) <= 200 ? best.key : null;
}
export function byEndOf(fns) {
  const m = new Map();
  for (const f of fns) m.get(f.end)?.push(f) ?? m.set(f.end, [f]);
  return m;
}

const EXITS = new Set(['ReturnStatement', 'ThrowStatement', 'BreakStatement', 'ContinueStatement']);
const exits = (node) => EXITS.has(node.type) || (!isFunction(node) && children(node).some(exits));
/** A point of the source that V8's innermost range there counts for this node. */
const probe = (node) => (node.type === 'BlockStatement' || node.type === 'SwitchCase' ? node.start + 1 : node.start);

/**
 * The blocks of the functions `keys` of a source: Map key -> { lines, blocks: [{ hash, at, line }] }. A block is what runs or does not run
 * as one: the function's body, a branch, a loop's body, a case, a handler, a side of ?: or the right of && || ??, a function without a name
 * inside, and what follows a statement that can leave. hash is of the block's own tokens, those of no block inside it, so it stands for
 * the same code at another commit; `at` is the offset to ask V8 about. Lines are counted from the source given.
 */
export function blocksOf(source, keys) {
  const o = outline(source), out = new Map();
  if (!o) return out;
  const wanted = new Set(keys), named = new Map();
  for (const f of o.fns) if (f.named && !named.has(f.end)) named.set(f.end, f.key);
  const { ast, tokens } = parse(source);
  const spans = [];
  const lineOf = (at) => source.slice(0, at).split('\n').length;

  function walk(node, key) {
    const add = (n, at = probe(n), end = n.end) => { if (wanted.has(key)) spans.push({ key, start: n.start, end, at }); };
    if (isFunction(node)) {
      const own = named.get(node.end);
      if (own !== undefined && own !== key) {
        key = own;
        // a named function inside takes its tokens out of the one around it, wanted or not
        spans.push({ key: wanted.has(key) ? key : null, start: node.start, end: node.end, at: probe(node.body), root: true });
      } else add(node.body);
    }
    if (node.type === 'IfStatement') { add(node.consequent); if (node.alternate) add(node.alternate); }
    else if (/^(For|ForIn|ForOf|While|DoWhile)Statement$/.test(node.type)) add(node.body);
    else if (node.type === 'SwitchCase') add(node);
    else if (node.type === 'CatchClause') add(node.body);
    else if (node.type === 'TryStatement' && node.finalizer) add(node.finalizer);
    else if (node.type === 'ConditionalExpression') { add(node.consequent); add(node.alternate); }
    else if (node.type === 'LogicalExpression') add(node.right);
    const list = node.type === 'BlockStatement' ? node.body : node.type === 'SwitchCase' ? node.consequent : [];
    for (let i = 1; i < list.length; i++) if (exits(list[i - 1])) add(list[i], list[i].start, list.at(-1).end);
    for (const c of children(node)) walk(c, key);
  }
  walk(ast, '');

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const open = [];
  let next = 0;
  for (const t of tokens) {
    if (t.start === t.end) continue;
    while (next < spans.length && spans[next].start <= t.start) open.push(spans[next++]);
    while (open.length && open.at(-1).end <= t.start) open.pop();
    if (open.length) (open.at(-1).words ??= []).push(source.slice(t.start, t.end));
  }
  for (const s of spans) {
    if (!s.key) continue;
    const f = out.get(s.key) ?? out.set(s.key, { lines: 0, blocks: [] }).get(s.key);
    if (s.root) f.lines = Math.max(f.lines, lineOf(s.end) - lineOf(s.start) + 1);
    // a block all of whose tokens lie in blocks inside it cannot be changed by itself
    if (s.words) f.blocks.push({ hash: createHash('sha1').update(s.words.join(' ')).digest('hex').slice(0, 10), at: s.at, line: lineOf(s.at) });
  }
  return out;
}

/** The blocks that ran, by V8's ranges of a whole script: the innermost range around a block's point says whether it did. A range of a
 *  whole function only (no block coverage) counts its blocks as run when it ran. */
export function ranBlocks(ranges, blocks) {
  return blocks.filter(({ at }) => {
    let best = null;
    for (const r of ranges) if (r.startOffset <= at && at < r.endOffset && (!best || r.endOffset - r.startOffset < best.endOffset - best.startOffset)) best = r;
    return !!best && best.count > 0;
  });
}
