// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO SOURCE NAMES WHAT NOTHING DEFINES (kanban #7650). `node --check` and an import take such a file, and the name throws only when its line runs:
// both readers of a federation's halt record named a function a change had removed, and no test ran those lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// what a page, a worker or an extension has beside Node's own names
const BROWSER = ['window', 'document', 'location', 'self', 'localStorage', 'sessionStorage', 'indexedDB', 'history', 'top', 'parent', 'caches', 'clients', 'registration', 'skipWaiting',
  'XMLHttpRequest', 'Image', 'Audio', 'Element', 'HTMLElement', 'Node', 'DOMParser', 'FileReader', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'Notification', 'Worker', 'CSS',
  'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'matchMedia', 'devicePixelRatio', 'innerWidth', 'innerHeight', 'visualViewport', 'opener', 'origin', 'isSecureContext',
  'addEventListener', 'removeEventListener', 'postMessage', 'open', 'close', 'alert', 'confirm', 'screen', 'chrome', 'require', 'module'];
const KNOWN = new Set([...Object.getOwnPropertyNames(globalThis), ...BROWSER]);

/** The names `source` reads or writes that neither it nor `KNOWN` defines: [{ name, line }]. */
export function undefinedNames(source) {
  const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true });
  const used = [];
  const scopeIn = (parent, isFunction) => ({ parent, names: new Set(), home: isFunction || !parent ? null : parent.home || parent });
  const names = (pattern, take) => {
    if (!pattern) return;
    if (pattern.type === 'Identifier') take(pattern.name);
    else if (pattern.type === 'ObjectPattern') for (const p of pattern.properties) names(p.type === 'RestElement' ? p.argument : p.value, take);
    else if (pattern.type === 'ArrayPattern') for (const e of pattern.elements) names(e, take);
    else if (pattern.type === 'AssignmentPattern') names(pattern.left, take);
    else if (pattern.type === 'RestElement') names(pattern.argument, take);
  };
  const walk = (node, scope) => {
    if (Array.isArray(node)) { for (const n of node) walk(n, scope); return; }
    if (!node || typeof node.type !== 'string') return;
    const each = (at, ...keys) => { for (const k of keys) walk(node[k], at); };
    switch (node.type) {
      case 'Identifier': used.push({ name: node.name, line: node.loc.start.line, scope }); return;
      case 'ImportDeclaration': for (const s of node.specifiers) scope.names.add(s.local.name); return;
      case 'ExportNamedDeclaration': if (node.declaration) each(scope, 'declaration'); else if (!node.source) for (const s of node.specifiers) walk(s.local, scope); return;
      case 'ExportAllDeclaration': case 'MetaProperty': case 'BreakStatement': case 'ContinueStatement': return;
      case 'LabeledStatement': each(scope, 'body'); return;
      case 'MemberExpression': each(scope, 'object'); if (node.computed) each(scope, 'property'); return;
      case 'Property': case 'MethodDefinition': case 'PropertyDefinition': if (node.computed) each(scope, 'key'); each(scope, 'value'); return;
      case 'VariableDeclaration': for (const d of node.declarations) names(d.id, (n) => (node.kind === 'var' ? scope.home || scope : scope).names.add(n)); each(scope, 'declarations'); return;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
        const inner = scopeIn(scope, true);
        if (node.id) (node.type === 'FunctionDeclaration' ? scope : inner).names.add(node.id.name);
        if (node.type !== 'ArrowFunctionExpression') inner.names.add('arguments');
        for (const p of node.params) names(p, (n) => inner.names.add(n));
        each(inner, 'params', 'body'); return;
      }
      case 'ClassDeclaration': case 'ClassExpression': {
        const inner = scopeIn(scope, false);
        if (node.id) { inner.names.add(node.id.name); if (node.type === 'ClassDeclaration') scope.names.add(node.id.name); }
        each(inner, 'superClass', 'body'); return;
      }
      case 'CatchClause': { const inner = scopeIn(scope, false); names(node.param, (n) => inner.names.add(n)); each(inner, 'param', 'body'); return; }
      case 'BlockStatement': case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': case 'SwitchStatement': case 'StaticBlock': scope = scopeIn(scope, node.type === 'StaticBlock'); break;
      default:
    }
    for (const [k, v] of Object.entries(node)) if (v && typeof v === 'object' && k !== 'loc') walk(v, scope);
  };
  walk(tree, scopeIn(null, true));
  const defined = ({ name, scope }) => { for (let s = scope; s; s = s.parent) if (s.names.has(name)) return true; return KNOWN.has(name); };
  return used.filter((u) => !defined(u)).map(({ name, line }) => ({ name, line }));
}

test('the check names a name nothing defines, wherever it stands, and no other', () => {
  const of = (s) => undefinedNames(s).map((x) => x.name);
  assert.deepEqual(of('export const f = (a) => { if (a) return gone(a); };'), ['gone']);
  assert.deepEqual(of('function f() { { let x = 1; } return x; }'), ['x'], 'a name of an inner block');
  assert.deepEqual(of('const o = { key: 1, short, [made]: 2 }; o.field; typeof o?.other;'), ['short', 'made']);
  assert.deepEqual(of('import d, { a as b } from "x"; import * as ns from "y"; export { b }; export { q } from "z"; d(ns);'), []);
  assert.deepEqual(of('function f({ a, b: [c, ...d] = [], ...e }, g = a) { if (g) var late = 1; try { c(d, e); } catch { return late; } out: for (const i of d) { for (;;) continue out; } return arguments[0] + h(); function h() {} }'), []);
  assert.deepEqual(of('class A { #p = 1; static { var s = 1; s; } m() { return this.#p + A.x; } } const B = class C { n() { return C; } }; new B(A);'), []);
});

test('no source or tool of the packages names what nothing defines', () => {
  // an app fetched at its pin is another repository's code, its page scripts read the client bundle's globals
  const fetched = new Set(Object.values(JSON.parse(readFileSync(`${ROOT}../apps.lock.json`, 'utf8')).apps).map((a) => a.copy.replace('packages/', '')));
  const files = readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory() && !fetched.has(d.name))
    .flatMap(({ name }) => ['src', 'tools', 'page'].flatMap((dir) => { try { return readdirSync(`${ROOT}${name}/${dir}`, { recursive: true }).map((f) => `${name}/${dir}/${f}`); } catch { return []; } }))
    .filter((f) => /\.m?js$/.test(f) && !f.includes('node_modules'));
  assert.ok(files.length > 500, `${files.length} files are read`);
  assert.deepEqual(files.flatMap((f) => undefinedNames(readFileSync(ROOT + f, 'utf8')).map((x) => `${f}:${x.line} ${x.name}`)), []);
});
