// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { Linter } from 'eslint';
import globals from 'globals';

const correctness = {
  'no-undef': 'error',
  'no-unreachable': 'error',
  'no-constant-binary-expression': 'error',
  'no-self-compare': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-const-assign': 'error',
  'no-async-promise-executor': 'error',
  'use-isnan': 'error',
};

function fixed(node) {
  return node?.type === 'Literal' && typeof node.value === 'number' && node.value >= 300;
}

const timing = {
  meta: { schema: [] },
  create(context) {
    function report(node, message) {
      const previous = context.sourceCode.lines[node.loc.start.line - 2] ?? '';
      if (!/^\s*\/\/ arena-timing: \S/.test(previous)) context.report({ node, message });
    }
    return {
      AwaitExpression(node) {
        const call = node.argument;
        const direct = call.type === 'CallExpression' && ['delay', 'sleep', 'wait', 'setTimeout'].includes(call.callee.name);
        const executor = call.type === 'NewExpression' && call.callee.name === 'Promise' && call.arguments[0];
        const body = executor?.body;
        const timer = body?.type === 'BlockStatement' && body.body.length === 1 ? body.body[0].expression : body;
        const resolves = timer?.type === 'CallExpression' && timer.callee.name === 'setTimeout'
          && timer.arguments[0]?.type === 'Identifier' && timer.arguments[0].name === executor.params?.[0]?.name;
        if ((direct && fixed(call.arguments[0])) || (resolves && fixed(timer.arguments[1]))) {
          report(node, 'Fixed test wait of 300 ms or more.');
        }
      },
      CallExpression(node) {
        const { callee, arguments: [condition] } = node;
        if (callee.name !== 'assert' && !(callee.object?.name === 'assert' && callee.property?.name === 'ok')) return;
        if (!['<', '<=', '>', '>='].includes(condition?.operator)) return;
        const elapsed = typeof condition.right.value === 'number' ? condition.left
          : typeof condition.left.value === 'number' ? condition.right : null;
        const clock = elapsed?.left?.callee;
        if (elapsed?.operator === '-' && ['Date', 'performance'].includes(clock?.object?.name) && clock.property?.name === 'now') {
          report(node, 'Test asserts an elapsed wall-time limit.');
        }
      },
    };
  },
};

export function included(file) {
  if (!/^(?:packages\/arena-[^/]+\/(?:src|test|tools)\/|tools\/|src\/arena-ui\/).*\.(?:[cm]?js|jsx)$/.test(file)) return false;
  if (/(?:^|\/)(?:dist|vendor|node_modules|hosted-games\/lib)\/|\.min\.js$/.test(file)) return false;
  if (/^src\/arena-ui\/(?:arena-(?:client|curve|nostr|react)|blwp.*|core-.*|site-react|(?:health|proposals|offline)\/react)\.js$/.test(file)) return false;
  return !file.endsWith('/vendor-qrcode.js');
}

export function lint(file, text, changed = null) {
  const test = /(?:\/test\/|\.test\.(?:[cm]?js|jsx)$)/.test(file);
  const browser = /^(?:src\/arena-ui\/|packages\/arena-(?:client|web)\/src\/)/.test(file);
  // These Node tools also run callbacks in the page.
  const mixed = /^packages\/arena-node\/tools\/(?:compat-extension\.mjs$|browser-check\/)/.test(file)
    || /^tools\/(?:hosted-games\/|hosted-nextblock\/|playtest\/|release\/.*-chrome\.mjs$)/.test(file);
  const config = {
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: file.endsWith('.jsx') } },
      sourceType: file.endsWith('.cjs') ? 'commonjs' : 'module',
      globals: mixed ? { ...globals.node, ...globals.browser } : browser ? globals.browser : globals.node,
    },
    plugins: { arena: { rules: { timing } } },
    rules: test ? { ...correctness, 'arena/timing': 'error' } : correctness,
  };
  return new Linter().verify(text, config, { allowInlineConfig: false }).filter((m) =>
    m.severity === 2 && (m.fatal || !changed || changed.some(([start, end]) =>
      m.line < end && (m.endLine ?? m.line) >= start)));
}

export function ranges(patch) {
  return Array.from(patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm),
    ([, line, count]) => [Number(line), Number(line) + Number(count ?? 1)]).filter(([a, b]) => a < b);
}
