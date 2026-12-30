// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CORE'S CALL DEPTH, COUNTED BY THE NODE (kanban #2220, #2476; the owner 2026-11-14: "the depth limit injected into the core at load").
//
// A core that recursed until V8's stack overflowed and caught the RangeError read a depth that moved with V8's tier-up: TurboFan
// compiles on a background thread, so whether a frame was interpreted or optimized when the stack ran out depended on timing.
// Measured: 40 fresh-thread replays of one input gave 11-37 different stateHashes; a core's meta read on the kept thread answered
// a run length of 90 and 91, and decide installed and not, over 16 loads. A fresh thread could not fix that - the core makes its
// own warm-up inside one call.
//
// So the overflow is never reached. Every core file goes through instrumentCore() (in core-compile-child.js) before it is compiled: every
// function body the core wrote (declarations, expressions, arrows, methods, getters, setters, class field initializers) counts
// one level on entry and gives it back on exit, and the level past DEPTH_MAX throws a RangeError at once - the same depth on
// every seat, every load and every tier, so a core that catches it reads the same number everywhere. DEPTH_MAX sits far below
// what the core thread's stack holds (CORE_STACK_MB), so V8's own overflow is not reached through the core's functions. Where it
// still is (a builtin's own recursion, a huge frame), it is made STICKY: every catch and finally the core wrote first asks
// __arena$c, which throws on again, and core-host.js fails the call - the core cannot read where it happened.
//
// The counting functions come from a module of the sandbox's own ('arena:depth', made in the core's realm by the lockdown) bound
// under names a core may not write (__arena$...): a core that names one, or imports 'arena:depth' itself, is refused - with no
// eval and no Function in the sandbox it cannot reach them any other way.
import { Parser } from './vendor/acorn.mjs';

/** The deepest a core's own functions may nest, counted per call. */
export const DEPTH_MAX = 10000;
/** The core thread's stack: room for DEPTH_MAX frames of about 3 kB each, far above what an honest core's frame takes. */
export const CORE_STACK_MB = 32;
export const DEPTH_SAID = `the core nested its calls more than ${DEPTH_MAX} deep`;
// kanban #3540 (the owner 2026-11-25, option 2): a built-in that recurses on the core's data (core-nest.js) counts each level of it
// on the same count as the core's own calls, so the two together stay under DEPTH_MAX; past it, this fixed refusal
export const NEST_SAID = `nesting deeper than ${DEPTH_MAX}: a built-in function recursed into the core's data past the cap`;
export const DEPTH_MODULE = 'arena:depth';
const RESERVED = '__arena$';
// A CORE'S SIZE, BOUNDED BEFORE IT IS INSTRUMENTED OR COMPILED (kanban #3052, #3067): instrumentCore ran in the seat's own thread on a
// core as large as a peer's package carries (16 MB, 1.8M `()=>0`: 4.6 s frozen, a 200 MB string), and a core with that many functions
// can run its thread out of heap while V8 compiles it - inside CompileModule, where the worker's resourceLimits abort the whole
// process. The shipped cores are about 440 kB and 280 functions; a core's files together may hold CORE_SOURCE_MAX bytes and
// CORE_FUNCTIONS_MAX functions (both checked here, the functions counted while the file is parsed, so the parse stops at the bound).
// WHAT IS COMPILED IS COUNTED, NOT ONLY WHAT THE CORE WROTE (kanban #3386, gap in #3067): every default value and every class field
// initializer is wrapped below in an arrow of its own, which V8 compiles like any other function, and none of them was counted: a
// 1.37 MB core of 350,000 `x=0` destructuring defaults and one real function became 40 MB of source and 350,000 functions, and its
// compile aborted the whole process again (worker.terminate() during the compile does not stop that). Each wrapper now costs one
// function. The parse stops at CORE_TOKENS_MAX tokens (shipped cores: ~52,600; a full parse of 2 MB of `x=0,` held the seat's thread
// 1.2 s and 334 MB before the walk could refuse it), and the instrumented text may hold CORE_INSTRUMENTED_MAX bytes (shipped: ~470 kB),
// checked before it is joined: what reaches the compile is bounded by its own size, not by what the wrappers add.
export const CORE_SOURCE_MAX = 2 * 1024 * 1024;
export const CORE_FUNCTIONS_MAX = 20000;
export const CORE_TOKENS_MAX = 250000;
export const CORE_INSTRUMENTED_MAX = 8 * 1024 * 1024;
/** A fresh budget for one core's files (loadCore makes one per core). */
export const coreBudget = () => ({ bytes: CORE_SOURCE_MAX, functions: CORE_FUNCTIONS_MAX, tokens: CORE_TOKENS_MAX, out: CORE_INSTRUMENTED_MAX });

const IMPORT = `import{e as ${RESERVED}e,x as ${RESERVED}x,c as ${RESERVED}c}from'${DEPTH_MODULE}';`;
// THE CORES OF VERSION-40 MANIFESTS (kanban #4453, ruling #4445 items 2-3, ruling #4446 (b)). Near the core thread's heap limit V8's GC timing,
// not the input, decided whether a call died (#4215: ~1.56 M small objects kept answered on some fresh threads and died on others), and a
// core that caught an engine error read V8's own text, which changes between Node builds (#4221: 2n ** -1n says 'undefined must be positive'
// on Node 24, 'Exponent must be positive' on 25). In a core named by a manifest that requires protocol 40 or later the instrumentation also
//  - counts, per call, every allocation it can see: each object and array literal, each `new`, each closure (a function, arrow or class made:
//    expressions where they are made, a block's function declarations as the block is entered, an object literal's function-valued
//    properties with the literal), each string a `+`, `+=` or template makes - and the string growth in bytes (2 per UTF-16 code unit of
//    what the result has past its longest string operand). Past CORE_CALL_ALLOCS or CORE_CALL_STRING_BYTES a RangeError is thrown and the
//    call is failed (sticky, as an overflow: catching it changes nothing) - the same count at every seat, whatever the GC does. The bounds
//    sit far below the heap (128 + 16 MB): the card's death came at ~1.56 M live objects. The array budget (core-host.js) stays as it is.
//  - hands the core no engine error text: a native error (one the core did not make with \`new\`) that reaches a catch binding, leaves one of
//    the core's functions or is handed to a rejection handler is first replaced by a fresh error of the same constructor with the fixed
//    message ENGINE_ERROR_SAID and no stack (an AggregateError keeps its errors, a SuppressedError its error and suppressed, each replaced
//    alike). Errors the core made itself keep their message.
// Below 40 nothing of this is written: those cores load byte for byte as before (ruling #4445 item 4).
// PER TICK (RULED #4481, comment 13722, 1): "per call" is one step of the game - the counters start again at every tick the core runs (each
// step of a replay or a warm run, each decide), with the same bounds; a replay of N ticks is N steps' work, not one.
export const CORE_CALL_ALLOCS = 1000000;
export const CORE_CALL_STRING_BYTES = 32 * 1024 * 1024;
export const ALLOCS_SAID = `the core allocated more than ${CORE_CALL_ALLOCS} objects, arrays, functions and strings in one tick`;
// kanban #4812: an element a built-in makes (Array(n), fill, from, concat ...) is charged as 1/CORE_ELEMENTS_PER_ALLOC of one allocation
// (an element is 8 bytes, a small object several times that): 1 M allocations hold at most 4 M elements a tick, ~32 MB, far below the heap.
export const CORE_ELEMENTS_PER_ALLOC = 4;
export const STRING_SAID = `the core grew its strings by more than ${CORE_CALL_STRING_BYTES} bytes in one tick`;
// RULED #4483 (comment 13735): THE RUN START has its own bound - a start builds the run once from its inputs (Orange Pill Run's level from the
// day's candles: 1.25-1.5 M allocations measured), it is not a step. And THE STATE A CORE KEEPS - the state object it hands back and every value
// its module scope reaches - is measured by the sandbox's fixed walk (stateSizeOf below) at every mark and at the end of a replay or warm-run
// call: past CORE_STATE_BYTES the call fails, sticky, alike everywhere. Garbage that dies within a tick costs nothing beyond the tick's count.
export const CORE_START_ALLOCS = 4000000;
export const CORE_START_STRING_BYTES = 64 * 1024 * 1024;
export const CORE_STATE_BYTES = 8 * 1024 * 1024;
// RULED #5219 (comment 15469, kanban #5144): A LEVEL SEED IS A RUN START, REPEATED. A core's levelSeed call may make up to LEVEL_SEED_TRIES
// tries (Orange Pill Run builds a level and plays it with its scripted players per try, 1.25-1.5 M allocations each), so the WHOLE call is
// held to CORE_LEVEL_SEED_ALLOCS = LEVEL_SEED_TRIES x CORE_START_ALLOCS allocations and CORE_START_STRING_BYTES of string growth - one fixed
// number at every seat - and what the core keeps is walked once at the end of the call (CORE_STATE_BYTES, #4483 Q2). A core that exports
// levelSeedTry(candles, roundId, config, i) is asked try by try instead, up to LEVEL_SEED_TRIES times, each try under the start's own bound
// (CORE_START_ALLOCS, CORE_START_STRING_BYTES) with the counters reset per try (the ruling's shape for later cores). Read at version 40 and
// later, as the other core bounds; below 40 levelSeed is asked exactly as before. A real heap death stays no answer (the seat abstains).
export const LEVEL_SEED_TRIES = 20;
export const CORE_LEVEL_SEED_ALLOCS = LEVEL_SEED_TRIES * CORE_START_ALLOCS;
export const STATE_SAID = `the core keeps more than ${CORE_STATE_BYTES} bytes of state`;
export const ENGINE_ERROR_SAID = 'an error of the engine (its text is not shown to a core)';
const V40_NAMES = ['A', 'W', 'K', 'N', 'S', 'P', 'Q', 'U', 'T', 'R', 'M', 'F'];
const IMPORT_V40 = `import{e as ${RESERVED}e,x as ${RESERVED}x,c as ${RESERVED}c,${V40_NAMES.map((k) => `${k} as ${RESERVED}${k}`).join(',')}}from'${DEPTH_MODULE}';`;
/** What the sandbox's own module exports (core-host.js): the depth count's, and the version-40 count's. */
export const DEPTH_EXPORTS = ['e', 'x', 'c', ...V40_NAMES];
/** What the driver (core-driver.js) imports of it: `tick`, the version-40 count's reset as each tick begins (RULED #4481). */
export const DRIVER_EXPORTS = ['tick', 'startBegins', 'mark', 'levelSeedBegins', 'counted'];
// kanban #2731 (#1489 r5-hosting-4): what leaves a core function by a throw asks the count too - an overflow raised in a builtin the
// function called (String() of a deep array) and taken by a promise's rejection handler passed no catch clause and was never made sticky;
// it now turns sticky as it leaves the first function of the core's it passes through, before any handler can read it
const ENTER = `${RESERVED}e();try{`, LEAVE = `}catch(${RESERVED}u){${RESERVED}c(${RESERVED}u);throw ${RESERVED}u;}finally{${RESERVED}x();}`;
const LEAVE_V40 = `}catch(${RESERVED}u){${RESERVED}c(${RESERVED}u);throw ${RESERVED}R(${RESERVED}u);}finally{${RESERVED}x();}`;

const tooBig = () => new Error(`the core is too large: its files may hold ${CORE_SOURCE_MAX} bytes, ${CORE_TOKENS_MAX} tokens and ${CORE_FUNCTIONS_MAX} functions `
  + `together (a default value or a class field counts as a function), and ${CORE_INSTRUMENTED_MAX} bytes once instrumented`);
/** Why these sources (an iterable of texts) are refused for their length alone, or null: asked before anything is made of them. */
export function sourceRefusal(texts, budget) {
  let length = 0;
  for (const text of texts) length += text.length;
  return length > budget.bytes ? tooBig().message : null;
}
/** The core file `text` with its depth counted; throws when it cannot be read or names what the count uses. */
export function instrumentCore(text, rel = 'core', budget = coreBudget(), { v40 = false } = {}) {
  const arrows = [];
  const pluses = [], plusEqs = [];   // kanban #4453: where each `+` and `+=` token starts (a comment between operands may hold one)
  const LEAVE_ = v40 ? LEAVE_V40 : LEAVE, $ = RESERVED;
  budget.bytes -= text.length;
  if (budget.bytes < 0) throw tooBig();
  // the parse stops once the arrows and `function`s it has seen (never more than the file's functions) pass what is left, or its tokens
  // do; the walk below then takes every function (methods, getters and setters too) and every wrapper it adds off the budget
  let seen = 0, over = false;
  let ast;
  try {
    ast = Parser.parse(text, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true,
      onToken: (t) => {
        if (t.type.label === '=>') arrows.push(t.end);
        else if (v40 && t.value === '+' && t.type.label === '+/-') pluses.push(t.start);
        else if (v40 && t.value === '+=') plusEqs.push(t.start);
        if (--budget.tokens < 0 || ((t.type.label === '=>' || t.type.label === 'function') && ++seen > budget.functions)) { over = true; throw tooBig(); }
      } });
  } catch (e) {
    if (over) throw tooBig();
    throw new Error(`the core's file ${rel} could not be read: ${String(e && e.message).slice(0, 200)}`);
  }
  // [position, order, text], applied from the end: at one position the lowest order ends up first - the import, then closes
  // (the deeper node's first), then opens (the outer node's first)
  const edits = [];
  // kanban #3386: the instrumented text - the file and every insertion - is charged as it is planned, before any of it is joined
  budget.out -= text.length;
  if (budget.out < 0) throw tooBig();
  // `del`: characters of the file the insertion takes the place of (kanban #4453: an operator token)
  const add = (at, order, s, del = 0) => { budget.out -= s.length; if (budget.out < 0) throw tooBig(); edits.push([at, order, s, del]); };
  const OPEN = (depth) => depth, CLOSE = (depth) => -1e9 - depth;
  const arrowAt = (node) => {
    // the `=>` of this arrow: the last one before its body (one inside a parameter's default value comes before it)
    let lo = 0, hi = arrows.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arrows[mid] <= node.body.start) lo = mid + 1; else hi = mid; }
    const at = arrows[lo - 1];
    if (!(at > node.start)) throw new Error(`the core's file ${rel} could not be read: an arrow without its =>`);
    return at;
  };
  // kanban #4453: the first token in `list` (sorted) at or after `from` and before `to`
  const tokenIn = (list, from, to) => {
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < from) lo = mid + 1; else hi = mid; }
    if (!(list[lo] >= from && list[lo] < to)) throw new Error(`the core's file ${rel} could not be read: an operator without its token`);
    return list[lo];
  };
  // kanban #4453: `node` wrapped in a call of the sandbox's, outside every edit of its own (pre before them, post after them) and inside its
  // parent's; a NewExpression's callee keeps parentheses round it, so \`new\` still takes the whole wrapped value
  const wrap = (node, depth, parent, pre, post, out = 0.5) => {
    const paren = parent && parent.type === 'NewExpression' && parent.callee === node;
    add(node.start, OPEN(depth) - out, (paren ? '(' : '') + pre); add(node.end, CLOSE(depth) + out, post + (paren ? ')' : ''));
  };
  const isMade = (n) => !!n && (n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression' || n.type === 'ClassExpression');
  const declsIn = (list) => { let n = 0; for (const st of list) if (st && st.type === 'FunctionDeclaration') n++; return n; };
  const classCount = (node) => 1 + node.body.body.filter((m) => m.type === 'MethodDefinition' && m.kind !== 'constructor').length;
  // a function, arrow or class made where an anonymous one takes its name from its place (NamedEvaluation): the name is given back by N
  const nameOf = (node, parent) => {
    if (!parent || !(node.type === 'ClassExpression' ? !node.id : node.type === 'ArrowFunctionExpression' || !node.id)) return null;
    if (parent.type === 'VariableDeclarator' && parent.init === node && parent.id.type === 'Identifier') return parent.id.name;
    if (parent.type === 'AssignmentExpression' && parent.right === node && parent.left.type === 'Identifier' && ['=', '||=', '&&=', '??='].includes(parent.operator)) return parent.left.name;
    if (parent.type === 'ExportDefaultDeclaration' && parent.declaration === node) return 'default';
    return null;
  };
  // WHAT A CLOSURE HOLDS IS WALKED TOO (kanban #4592, gap in RULED #4483 Q2): the state walk counted a function as 16 bytes, so a core kept its
  // growing state where no walk looked - in a closure's scope (`const keep = (() => { const a = []; return (x) => a.push(x); })()`), and the
  // 8 MiB bound never fired. Each function, class and object literal a version-40 core makes is now handed, as it is made, to the sandbox's F
  // with a getter of the names it closes over (those of an enclosing scope that is not the module's top level - M walks those); the walk reads
  // them through it wherever it meets the function. free(node): those names (and `this`, `arguments` an arrow takes from its place)
  const free = new Map();
  const namesOf = (p, set) => {
    if (!p) return;
    if (p.type === 'Identifier') set.add(p.name);
    else if (p.type === 'ObjectPattern') for (const q of p.properties) namesOf(q.type === 'RestElement' ? q.argument : q.value, set);
    else if (p.type === 'ArrayPattern') for (const q of p.elements) namesOf(q, set);
    else if (p.type === 'RestElement') namesOf(p.argument, set);
    else if (p.type === 'AssignmentPattern') namesOf(p.left, set);
  };
  const isFn = (n) => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';
  const kids = (n, f) => {
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') f(c); } else if (v && typeof v === 'object' && typeof v.type === 'string') f(v);
    }
  };
  // the `var`s of a function's own scope (not of a function, or static block, inside it)
  const varsIn = (n, set) => {
    if (n.type === 'VariableDeclaration' && n.kind === 'var') for (const d of n.declarations) namesOf(d.id, set);
    kids(n, (c) => { if (!isFn(c) && c.type !== 'StaticBlock' && c.type !== 'ClassBody') varsIn(c, set); else if (c.type === 'ClassBody') kids(c, (m) => { if (m.computed) varsIn(m.key, set); }); });
  };
  const tops = new Set(ast.body.map((st) => ((st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration') && st.declaration ? st.declaration : st)));
  const inner = new Set();   // every name declared anywhere but as a binding of the module's top level
  if (v40) {
    const decl = (n) => {
      switch (n.type) {
        case 'VariableDeclaration': if (!tops.has(n)) for (const d of n.declarations) namesOf(d.id, inner); break;
        case 'FunctionDeclaration': case 'ClassDeclaration': if (!tops.has(n) && n.id) inner.add(n.id.name); break;
        case 'FunctionExpression': case 'ClassExpression': if (n.id) inner.add(n.id.name); break;
        case 'CatchClause': if (n.param) namesOf(n.param, inner); break;
        default: break;
      }
      if (isFn(n)) for (const p of n.params) namesOf(p, inner);
      kids(n, decl);
    };
    decl(ast);
    const scan = (n, out) => {
      switch (n.type) {
        case 'Identifier': out.add(n.name); return;
        case 'ThisExpression': out.add('this'); return;
        case 'MemberExpression': scan(n.object, out); if (n.computed) scan(n.property, out); return;
        case 'Property': case 'MethodDefinition': case 'PropertyDefinition': if (n.computed) scan(n.key, out); if (n.value) scan(n.value, out); return;
        case 'LabeledStatement': scan(n.body, out); return;
        case 'BreakStatement': case 'ContinueStatement': case 'MetaProperty': case 'ImportDeclaration': case 'ExportAllDeclaration': return;
        case 'ExportNamedDeclaration': if (n.declaration) scan(n.declaration, out); return;
        case 'ClassDeclaration': case 'ClassExpression': {
          const mine = new Set();
          if (n.superClass) scan(n.superClass, mine);
          scan(n.body, mine);
          // a class's getter runs in a static block of its own: `this` there is the class, and `arguments` may not be named
          const list = [...mine].filter((k) => k !== 'this' && k !== 'arguments' && !(n.id && k === n.id.name) && inner.has(k));
          free.set(n, list);
          for (const k of mine) if (!(n.id && k === n.id.name)) out.add(k);
          return;
        }
        case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
          const mine = new Set(), own = new Set();
          for (const p of n.params) { scan(p, mine); namesOf(p, own); }
          scan(n.body, mine);
          if (n.type !== 'ArrowFunctionExpression') { own.add('this'); own.add('arguments'); }
          if (n.type === 'FunctionExpression' && n.id) own.add(n.id.name);
          if (n.body.type === 'BlockStatement') {
            for (const st of n.body.body) {
              if (st.type === 'VariableDeclaration') for (const d of st.declarations) namesOf(d.id, own);
              else if ((st.type === 'FunctionDeclaration' || st.type === 'ClassDeclaration') && st.id) own.add(st.id.name);
            }
            varsIn(n.body, own);
          }
          const list = [...mine].filter((k) => !own.has(k) && (k === 'this' || k === 'arguments' || inner.has(k)));
          free.set(n, list);
          for (const k of list) out.add(k);
          for (const k of mine) if (!own.has(k)) out.add(k);
          return;
        }
        default: kids(n, (c) => scan(c, out));
      }
    };
    scan(ast, new Set());
  }
  // F's getter of `list`: one function more for V8 to compile, charged as one (kanban #3386)
  const getterOf = (list) => {
    if (--budget.functions < 0) throw tooBig();
    return `${list.length},(${$}i)=>{switch(${$}i){${list.map((k, i) => `case ${i}:return ${k};`).join('')}}}`;
  };
  const counted = (node, depth, parent) => {
    switch (node.type) {
      case 'ObjectExpression': {
        // the literal and each function-valued property made with it (a method, getter or setter too), so none of them is wrapped
        const n = 1 + node.properties.filter((p) => p.type === 'Property' && isMade(p.value)).length;
        wrap(node, depth, parent, `${$}W(${n},`, ')');
        // kanban #4592: its methods and the functions made with it close over the union of what each does
        const u = new Set();
        for (const p of node.properties) if (p.type === 'Property' && isMade(p.value)) for (const k of free.get(p.value) || []) u.add(k);
        if (u.size) wrap(node, depth, parent, `${$}F(`, `,${getterOf([...u])},1)`, 0.75);
        break;
      }
      case 'ArrayExpression': wrap(node, depth, parent, `${$}W(1,`, ')'); break;
      case 'NewExpression': wrap(node, depth, parent, `${$}K(`, ')'); break;
      case 'FunctionExpression': case 'ArrowFunctionExpression': case 'ClassExpression': {
        if (parent && ((parent.type === 'Property' && parent.value === node) || parent.type === 'MethodDefinition')) break;   // counted with its object or class
        const n = node.type === 'ClassExpression' ? classCount(node) : 1, name = nameOf(node, parent);
        if (name !== null) wrap(node, depth, parent, `${$}N(${n},`, `,${JSON.stringify(name)})`);
        else wrap(node, depth, parent, `${$}W(${n},`, ')');
        // kanban #4592: a function or arrow is handed to F as it is made (a class hands itself, from its first static block)
        const list = node.type === 'ClassExpression' ? [] : free.get(node) || [];
        if (list.length) wrap(node, depth, parent, `${$}F(`, `,${getterOf(list)},0)`, 0.75);
        break;
      }
      case 'ClassDeclaration': {
        const at = parent && (parent.type === 'ExportNamedDeclaration' || parent.type === 'ExportDefaultDeclaration') ? parent.start : node.start;
        add(at, OPEN(depth) - 2, `${$}A(${classCount(node)});`);
        break;
      }
      case 'BlockStatement': case 'StaticBlock': {
        // a block's function declarations are made as it is entered (a module's own top level is made once, at its load, and bounded by its size)
        const n = declsIn(node.body);
        // kanban #4592: and each is handed to F there, before any code of the block runs
        const held = node.body.filter((st) => st && st.type === 'FunctionDeclaration' && (free.get(st) || []).length)
          .map((st) => `${$}F(${st.id.name},${getterOf(free.get(st))},0);`).join('');
        if (n) add(node.start + 1, OPEN(depth) + 0.5, `${$}A(${n});${held}`);
        break;
      }
      case 'SwitchStatement': {
        const n = node.cases.reduce((k, c) => k + declsIn(c.consequent), 0);
        // kanban #4592: a function declared in a case is made where no edit can hand it to F first
        if (n) throw new Error(`the core's file ${rel} declares a function directly in a switch case, and a version-40 core declares its functions in a block`);
        if (n) { add(node.discriminant.start, OPEN(depth) + 0.25, `${$}W(${n},`); add(node.discriminant.end, CLOSE(depth) - 0.25, ')'); }
        break;
      }
      case 'BinaryExpression':
        if (node.operator === '+' && !(node.left.type === 'Literal' && typeof node.left.value === 'number' && node.right.type === 'Literal' && typeof node.right.value === 'number')) {
          wrap(node, depth, parent, `${$}S(`, ')');
          add(tokenIn(pluses, node.left.end, node.right.start), 0, ',', 1);
        }
        break;
      case 'AssignmentExpression':
        if (node.operator === '+=') {
          if (node.left.type === 'Identifier') {
            // x += y is x = S(x, y): x read, y evaluated, then added - the order the operator keeps
            add(tokenIn(plusEqs, node.left.end, node.right.start), 0, `= ${$}S(${node.left.name},`, 2);
            add(node.end, CLOSE(depth) + 0.5, ')');
          } else {
            // o.p += y: what y adds is read on its way in (P), the sum on its way out (Q)
            add(node.right.start, OPEN(depth + 1) - 0.75, `${$}P(`); add(node.right.end, CLOSE(depth + 1) + 0.75, ')');
            wrap(node, depth, parent, `${$}Q(`, ')');
          }
        }
        break;
      case 'TemplateLiteral':
        if (node.expressions.length && !(parent && parent.type === 'TaggedTemplateExpression')) {
          for (const x of node.expressions) { add(x.start, OPEN(depth + 1) - 0.75, `${$}U(`); add(x.end, CLOSE(depth + 1) + 0.75, ')'); }
          wrap(node, depth, parent, `${$}T(`, `,${node.expressions.length})`);
        }
        break;
      default: break;
    }
  };
  // what entering a function makes besides its body's declarations: an async or generator call's promise or generator, a rest parameter's array
  const madeOnEntry = (node) => (node.async || node.generator ? 1 : 0) + (node.params.some((p) => p.type === 'RestElement') ? 1 : 0);
  const walk = (node, depth, parent = null) => {
    if (!node || typeof node.type !== 'string') return;
    if (v40) counted(node, depth, parent);
    switch (node.type) {
      case 'Identifier': case 'PrivateIdentifier':
        if (node.name.startsWith(RESERVED)) throw new Error(`the core's file ${rel} names ${node.name}, and ${RESERVED} names are the sandbox's`);
        // kanban #4592: what a private name (#x) holds no walk can read (Reflect.ownKeys does not list it): a version-40 core has none
        if (v40 && node.type === 'PrivateIdentifier') throw new Error(`the core's file ${rel} names the private #${node.name}, and a version-40 core keeps no private names (the state walk cannot read them)`);
        break;
      case 'ClassBody': {
        // kanban #4592: a class hands itself, its statics and its prototype's methods to F before any static code of the core's runs
        const list = v40 ? free.get(parent) || [] : [];
        if (list.length) { if (--budget.functions < 0) throw tooBig(); add(node.start + 1, OPEN(depth) + 0.9, `static{${$}F(this,${getterOf(list)},2);}`); }
        break;
      }
      case 'ImportDeclaration': case 'ExportNamedDeclaration': case 'ExportAllDeclaration':
        // the sandbox's own module is never the core's to import (every other specifier is the gate's in core-host.js)
        if (node.source && String(node.source.value) === DEPTH_MODULE) throw new Error(`the core imports "${node.source.value}", and a core may import only its own files`);
        break;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression':
        if (--budget.functions < 0) throw tooBig();
      {
        const made = v40 && madeOnEntry(node) ? `${$}A(${madeOnEntry(node)});` : '';
        if (node.body.type === 'BlockStatement' && node.body.end - node.body.start === 2) add(node.body.start + 1, OPEN(depth), ENTER + made + LEAVE_);   // {}
        else if (node.body.type === 'BlockStatement') { add(node.body.start + 1, OPEN(depth), ENTER + made); add(node.body.end - 1, CLOSE(depth), LEAVE_); }
        else { add(arrowAt(node), OPEN(depth), `{${ENTER}${made}return (`); add(node.end, CLOSE(depth), `);${LEAVE_}}`); }
        break;
      }
      case 'PropertyDefinition':
        // a field's initializer runs as a function of its own (an implicit constructor recursing through `new` is counted here)
        // kanban #3386: that wrapper is a function V8 compiles, so it costs one
        if (node.value) {
          if (--budget.functions < 0) throw tooBig();
          add(node.value.start, OPEN(depth), `(()=>{${ENTER}return (`); add(node.value.end, CLOSE(depth), `);${LEAVE_}})()`);
        }
        break;
      case 'AssignmentPattern':
        // A DEFAULT VALUE RUNS BEFORE THE BODY'S COUNT (kanban #2837, #1489 r24-hosting-1): function f(k, d = k > 0 ? 1 + f(k - 1) : 0) nested
        // through its parameter defaults uncounted, past DEPTH_MAX into V8's own overflow, whose depth moves with tier-up. Every default value
        // (a parameter's, a destructuring pattern's) is now counted as a function of its own, as a class field's initializer is - an arrow, so
        // `this` and `arguments` read as before. kanban #3386: that arrow is compiled like any other function, so it costs one
        if (node.right) {
          if (--budget.functions < 0) throw tooBig();
          add(node.right.start, OPEN(depth), `(()=>{${ENTER}return (`); add(node.right.end, CLOSE(depth), `);${LEAVE_}})()`);
        }
        break;
      case 'CatchClause':
        // a caught error asks the count first: past a stack overflow (sticky) it is thrown on
        if (!node.param) add(node.body.start, OPEN(depth), `(${RESERVED}t)`);
        add(node.body.start + 1, OPEN(depth), node.param && node.param.type !== 'Identifier' ? `${RESERVED}c();` : `${RESERVED}c(${node.param ? node.param.name : `${RESERVED}t`});`
          + (v40 && node.param && node.param.type === 'Identifier' ? `${node.param.name}=${RESERVED}R(${node.param.name});` : ''));   // kanban #4453
        break;
      case 'TryStatement':
        if (node.finalizer) add(node.finalizer.start + 1, OPEN(depth), `${RESERVED}c();`);
        // A TRY WHOSE CATCH CANNOT HAND C THE CAUGHT VALUE (kanban #2712, audit #1489 r4-hosting-5, high): `catch ({ message })` (a destructuring
        // parameter) and a `finally` with no catch (whose return, break or throw swallows what was thrown) let V8's own overflow pass c unseen,
        // and the core read where it happened. Its block is wrapped - inserted text only - in a try whose catch asks c with the value and throws
        // it on: an overflow is sticky before the core's own catch or finally runs, and anything else goes on exactly as before.
        if (!node.handler || (node.handler.param && node.handler.param.type !== 'Identifier')) {
          add(node.block.start, OPEN(depth), '{try');
          add(node.block.end, CLOSE(depth), `catch(${RESERVED}w){${RESERVED}c(${RESERVED}w);throw ${v40 ? `${RESERVED}R(${RESERVED}w)` : `${RESERVED}w`};}}`);
        }
        break;
      default: break;
    }
    for (const k of Object.keys(node)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = node[k];
      if (Array.isArray(v)) { for (const c of v) walk(c, depth + 1, node); } else if (v && typeof v === 'object' && typeof v.type === 'string') walk(v, depth + 1, node);
    }
  };
  walk(ast, 0);
  // a hashbang line stays the first; the import goes on the first line of code, so the core's line numbers do not move
  // RULED #4483 Q2 1: the module's top-level bindings, handed to the walk as a getter M reads each one through (one in its TDZ is skipped)
  let IMPORT_ = IMPORT;
  if (v40) {
    const names = new Set();
    const bind = (p) => {
      if (!p) return;
      if (p.type === 'Identifier') names.add(p.name);
      else if (p.type === 'ObjectPattern') for (const q of p.properties) bind(q.type === 'RestElement' ? q.argument : q.value);
      else if (p.type === 'ArrayPattern') for (const q of p.elements) bind(q);
      else if (p.type === 'RestElement') bind(p.argument);
      else if (p.type === 'AssignmentPattern') bind(p.left);
    };
    for (let st of ast.body) {
      if ((st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration') && st.declaration) st = st.declaration;
      if (st.type === 'VariableDeclaration') for (const d of st.declarations) bind(d.id);
      else if ((st.type === 'FunctionDeclaration' || st.type === 'ClassDeclaration') && st.id) names.add(st.id.name);
      else if (st.type === 'ImportDeclaration') for (const sp of st.specifiers) names.add(sp.local.name);
      // kanban #4592: and a `var` of the top level inside a block, a loop or an if - the module's binding too
      if (st.type !== 'VariableDeclaration' && !isFn(st) && st.type !== 'ClassDeclaration') varsIn(st, names);
    }
    const list = [...names];
    const get = `${$}M(${list.length},(${$}i)=>{switch(${$}i){${list.map((n, i) => `case ${i}:return ${n};`).join('')}}});`;
    budget.out -= get.length; if (budget.out < 0) throw tooBig();
    IMPORT_ = IMPORT_V40 + get;
  }
  if (!text.startsWith('#!')) add(0, -Infinity, IMPORT_);
  else if (text.indexOf('\n') >= 0) add(text.indexOf('\n') + 1, -Infinity, IMPORT_);
  else add(text.length, -Infinity, '\n' + IMPORT_);
  edits.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  // ONE PASS, LINEAR (kanban #2675, audit #1489 r2-hosting-13, high): each edit was applied as out.slice(0, at) + s + out.slice(at),
  // copying the whole growing text per edit - O(N x length) in the seat's own thread before any trial deadline (30k tiny functions,
  // 180 kB: 4.5 s frozen; a 16 MB package: minutes). The same edits in the same order, gathered back to front and joined once:
  // byte for byte the text the old loop made (an edit at the same place as an earlier one still lands before it)
  const parts = [];
  let upTo = text.length;
  for (const [at, , s, del] of edits) { parts.push(text.slice(Math.min(at + del, upTo), upTo), s); upTo = at; }
  parts.push(text.slice(0, upTo));
  return parts.reverse().join('');
}

/** The lockdown's half (core-host.js): the counting functions, made in the core's realm. `RangeErr` is the realm's RangeError,
 *  taken before any core code ran. Answers { e, x, c, begin(), over() } and the version-40 count's functions (kanban #4453; with `v40` false
 *  they are never imported, and R hands every error on as it is). Inserted as source text into the lockdown script. */
export const depthLockdown = (v40) => `(() => {
    const max = ${DEPTH_MAX}, said = ${JSON.stringify(DEPTH_SAID)}, RE = RangeError, isArr = Array.isArray, ownDesc = Object.getOwnPropertyDescriptor, isProto = Object.prototype.isPrototypeOf, apply = Reflect.apply, REp = RangeError.prototype;
    let d = 0, sticky = null;
    const e = () => { if (sticky !== null) throw new RE(sticky); if (++d > max) { d--; throw new RE(said); } };
    const x = () => { if (d > 0) d--; };
    const overflow = 'Maximum call stack size exceeded';
    // kanban #2712: an overflow WRAPPED (a SuppressedError's error / suppressed, an AggregateError's errors, a cause) is the overflow too -
    // own data properties only, a few levels deep, so no getter of the core's runs here
    // kanban #3065 (audit hosting r4-3-1, gap in #2712): the walk stopped 4 levels down and read 16 of an AggregateError's errors, so an overflow
    // a DisposableStack wrapped in 6 SuppressedErrors was not sticky. It now walks every wrapped value (own data properties only) with no fixed
    // depth, each object once; a wrapping too large to walk (more than WALK_MOST objects) counts as the overflow - the same answer on every
    // machine. Only what was taken before any core code ran is used (no array or WeakSet method the core could replace)
    const WALK_MOST = 4096, WS = WeakSet, wsAdd = WeakSet.prototype.add, wsHas = WeakSet.prototype.has, KEYS = ['error', 'suppressed', 'cause'];
    const isOverflow = (err0) => {
      if (err0 === null || typeof err0 !== 'object') return false;
      const todo = { __proto__: null, 0: err0 }, seen = new WS();   // a null-prototype stack: no setter a core put on Array.prototype is hit
      let top = 1, n = 0;
      while (top > 0) {
        const err = todo[--top];
        if (err === null || typeof err !== 'object' || apply(wsHas, seen, [err])) continue;
        apply(wsAdd, seen, [err]);
        if (++n > WALK_MOST) return true;
        if (apply(isProto, REp, [err])) { const m = ownDesc(err, 'message'); if (m && m.value === overflow) return true; }
        for (let j = 0; j < 3; j++) { const v = ownDesc(err, KEYS[j]); if (v && 'value' in v) { if (top >= WALK_MOST) return true; todo[top++] = v.value; } }
        const es = ownDesc(err, 'errors');
        if (es && 'value' in es && isArr(es.value)) {
          const len = ownDesc(es.value, 'length'), L = len && typeof len.value === 'number' ? len.value : 0;
          if (L > WALK_MOST) return true;
          for (let i = 0; i < L; i++) { const v = ownDesc(es.value, String(i)); if (v && 'value' in v) { if (top >= WALK_MOST) return true; todo[top++] = v.value; } }
        }
      }
      return false;
    };
    const c = (err) => {
      if (sticky !== null) throw new RE(sticky);
      if (isOverflow(err)) { sticky = 'the core overflowed the stack'; throw new RE(sticky); }
    };
    // kanban #3540: one level of a built-in's recursion into the core's data (core-nest.js), on the same count as e(); fits(k) says
    // whether k more levels stay under the cap, deny() refuses - the lockdown's own, never the core's
    const nestSaid = ${JSON.stringify(NEST_SAID)};
    const n = () => { if (sticky !== null) throw new RE(sticky); if (++d > max) { d--; throw new RE(nestSaid); } };
    const fits = (k) => d + k <= max;
    const deny = () => { if (sticky !== null) throw new RE(sticky); throw new RE(nestSaid); };
    // k levels at once (JSON.stringify's, which V8 holds on its stack while it calls the core's replacer), and given back
    const lift = (k) => { if (sticky !== null) throw new RE(sticky); if (d + k > max) throw new RE(nestSaid); d += k; };
    const drop = (k) => { d = d > k ? d - k : 0; };
    // THE VERSION-40 COUNT (kanban #4453, ruling #4445 items 2-3): allocations and string growth per call, sticky past either bound
    const v40 = ${v40 ? 'true' : 'false'}, ALLOCS = ${CORE_CALL_ALLOCS}, BYTES = ${CORE_CALL_STRING_BYTES};
    const allocsSaid = ${JSON.stringify(ALLOCS_SAID)}, bytesSaid = ${JSON.stringify(STRING_SAID)};
    // RULED #4483 Q1: a run's start is held to its own bound
    const START_ALLOCS = ${CORE_START_ALLOCS}, START_BYTES = ${CORE_START_STRING_BYTES};
    const startAllocsSaid = ${JSON.stringify(`the core allocated more than ${CORE_START_ALLOCS} objects, arrays, functions and strings in its run's start`)};
    const startBytesSaid = ${JSON.stringify(`the core grew its strings by more than ${CORE_START_STRING_BYTES} bytes in its run's start`)};
    // RULED #5219: a level seed call as a whole (up to LEVEL_SEED_TRIES starts)
    const SEED_ALLOCS = ${CORE_LEVEL_SEED_ALLOCS};
    const seedAllocsSaid = ${JSON.stringify(`the core allocated more than ${CORE_LEVEL_SEED_ALLOCS} objects, arrays, functions and strings in its level seed`)};
    const seedBytesSaid = ${JSON.stringify(`the core grew its strings by more than ${CORE_START_STRING_BYTES} bytes in its level seed`)};
    let allocs = 0, bytes = 0, elems = 0, limA = ALLOCS, limB = BYTES, saidA = allocsSaid, saidB = bytesSaid;
    const A = (k) => { if (sticky !== null) throw new RE(sticky); allocs += k; if (allocs > limA) { sticky = saidA; throw new RE(sticky); } };
    const grow = (k) => { if (k > 0) { bytes += 2 * k; if (bytes > limB) { sticky = saidB; throw new RE(sticky); } } };
    // kanban #4812: the elements a built-in makes, ELEMENTS_PER_ALLOC to one allocation of the count (below 40: nothing is counted)
    const ELEMS = ${CORE_ELEMENTS_PER_ALLOC}, floor = Math.floor;
    const E = (k) => { if (!v40 || !(k > 0)) return; if (sticky !== null) throw new RE(sticky); elems += k; if (elems >= ELEMS) { const u = floor(elems / ELEMS); elems -= u * ELEMS; A(u); } };
    const W = (k, v) => { A(k); return v; };
    // a function or class that takes its name from its place: the name the wrapping took from it is given back (its own static 'name' is kept)
    const defProp = Object.defineProperty, isError = typeof Error.isError === 'function' ? Error.isError : (v) => apply(isProto, Error.prototype, [v]), ownName = (f) => ownDesc(f, 'name');
    const N = (k, f, name) => { A(k); const d = ownName(f); if (d && d.value === '') defProp(f, 'name', { value: name, writable: false, enumerable: false, configurable: true }); return f; };
    const strLen = (v) => (typeof v === 'string' ? v.length : 0);
    // a + b, as the operator does it (both evaluated, then ToPrimitive left, right); what is new is the result past its longest string operand
    const S = (a, b) => { const v = a + b; if (typeof v === 'string') { A(1); const l = strLen(a), r = strLen(b); grow(v.length - (l > r ? l : r)); } return v; };
    // o.p += y: P sees y on its way in (its length, when it is a primitive), Q the sum
    let pLen = -1;
    const P = (v) => { pLen = typeof v === 'string' ? v.length : (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean' || v == null) ? String(v).length : -1; return v; };
    const Q = (v) => { if (typeof v === 'string') { A(1); const r = pLen; pLen = -1; grow(r < 0 ? v.length : v.length - (v.length - r > r ? v.length - r : r)); } return v; };
    // a template's substitutions, each made a string where the template makes it (U), and the template (T): past its longest substitution
    const subs = { __proto__: null }; let top = 0;
    const U = (v) => { const s = \`\${v}\`; if (top < 4096) subs[top++] = s.length; return s; };
    const T = (v, k) => { let most = 0; for (let i = 0; i < k && top > 0; i++) { const l = subs[--top]; if (l > most) most = l; } A(1); grow(v.length - most); return v; };
    // THE ENGINE'S ERRORS (ruling #4446 (b)): the errors the core made (K: its \`new\`) and the replacements are its; any other native error is
    // replaced before the core can read it
    const made = new WS(), getProto = Reflect.getPrototypeOf, construct = Reflect.construct;
    const K = (v) => { A(1); if (v40 && v !== null && typeof v === 'object' && isError(v)) apply(wsAdd, made, [v]); return v; };
    const engineSaid = ${JSON.stringify(ENGINE_ERROR_SAID)};
    const SE = typeof SuppressedError === 'function' ? SuppressedError : null;
    const kinds = [AggregateError, SE, TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError, Error].filter((k) => k);
    const protos = kinds.map((k) => k.prototype);
    const R = (err, deep = 0) => {
      if (!v40 || err === null || typeof err !== 'object' || !isError(err) || apply(wsHas, made, [err])) return err;
      const p = getProto(err);
      let C = Error;
      for (let i = 0; i < protos.length; i++) if (protos[i] === p) { C = kinds[i]; break; }
      if (C === Error && p !== Error.prototype) for (let i = 0; i < protos.length; i++) if (apply(isProto, protos[i], [err])) { C = kinds[i]; break; }
      const inner = (k) => { const v = ownDesc(err, k); return v && 'value' in v ? (deep < 8 ? R(v.value, deep + 1) : undefined) : undefined; };
      let f;
      if (C === AggregateError) {
        const es = ownDesc(err, 'errors'), list = [];
        if (es && 'value' in es && isArr(es.value)) {
          const len = ownDesc(es.value, 'length'), L = len && typeof len.value === 'number' ? (len.value > WALK_MOST ? WALK_MOST : len.value) : 0;
          for (let i = 0; i < L; i++) { const v = ownDesc(es.value, String(i)); defProp(list, i, { value: v && 'value' in v ? (deep < 8 ? R(v.value, deep + 1) : undefined) : undefined, writable: true, enumerable: true, configurable: true }); }
        }
        f = construct(C, [list, engineSaid]);
      } else if (SE !== null && C === SE) f = construct(C, [inner('error'), inner('suppressed'), engineSaid]);
      else f = construct(C, [engineSaid]);
      defProp(f, 'stack', { value: undefined, writable: true, enumerable: false, configurable: true });
      apply(wsAdd, made, [f]);
      return f;
    };
    // RULED #4481 (comment 13722) 1: the count is per TICK - each step of a replay or a warm run (and the start), each decide (one call). The
    // driver calls tick() as each begins; a crossed bound stays sticky. Below 40 nothing reads the counters.
    const tick = () => { allocs = 0; bytes = 0; elems = 0; top = 0; pLen = -1; limA = ALLOCS; limB = BYTES; saidA = allocsSaid; saidB = bytesSaid; };
    const startBegins = () => { tick(); limA = START_ALLOCS; limB = START_BYTES; saidA = startAllocsSaid; saidB = startBytesSaid; };
    const levelSeedBegins = () => { tick(); limA = SEED_ALLOCS; limB = START_BYTES; saidA = seedAllocsSaid; saidB = seedBytesSaid; };
    // whether this core's calls are counted (version 40 or later): the driver asks levelSeedTry only then (RULED #5219 4-5)
    const counted = () => v40;
    // RULED #4483 Q2: THE STATE WALK. Roots: the state object, the core's module namespace (the driver's) and every top-level binding of each
    // module (M, written in by instrumentCore). Sizes by fixed rules: typed arrays, ArrayBuffers and DataViews by byteLength; strings 2 bytes a
    // code unit; numbers 8; booleans, null, undefined 1; BigInt 8 per started 64 bits; symbols 8; arrays 16 + their elements; Map and Set 16 +
    // their entries; any other object (a function too, kanban #4592) 16 + per own key (2 x its length) + its value (an accessor: its getter and
    // setter, never called) + its prototype when that is the core's, and what F or bind kept for it (what it closes over, binds). Each object once (identity); the built-ins and the sandbox's own objects are not walked.
    // Only what was taken before any core code ran is used; the walk stops as soon as the total passes the bound.
    const STATE = ${CORE_STATE_BYTES}, stateSaid = ${JSON.stringify(STATE_SAID)};
    const ownKeys = Reflect.ownKeys, gProto = Reflect.getPrototypeOf;
    const modules = [];
    const M = (k, get) => { if (modules.length < 4096) modules[modules.length] = { k, get }; };
    const mathCeil = Math.ceil, bigToStr = BigInt.prototype.toString;
    const TAp = Object.getPrototypeOf(Int8Array.prototype);
    const uc = (o, k) => { const g = ownDesc(o, k).get; return (v) => apply(g, v, []); };
    const taLen = uc(TAp, 'byteLength'), abLen = uc(ArrayBuffer.prototype, 'byteLength'), dvLen = typeof DataView === 'function' ? uc(DataView.prototype, 'byteLength') : () => { throw 0; };
    const mapSize = uc(Map.prototype, 'size'), setSize = uc(Set.prototype, 'size'), mapEach = Map.prototype.forEach, setEach = Set.prototype.forEach;
    // kanban #4592: what each function, class and object literal the core makes closes over (F, written in by instrumentCore), and what a bound
    // function holds (its target and arguments) - a getter of the sandbox's per object, the first one kept: every function is handed over as it
    // is made, before the core can reach it. Read by the walk wherever it meets the object.
    const WMap = WeakMap, wmGet = WeakMap.prototype.get, wmSet = WeakMap.prototype.set, wmHas = WeakMap.prototype.has;
    const held = new WMap();
    const isRef = (v) => v !== null && (typeof v === 'object' || typeof v === 'function');
    const hold = (v, h) => { if (isRef(v) && !apply(wmHas, held, [v])) apply(wmSet, held, [v, h]); };
    const F = (v, k, get, mode) => {
      if (!v40 || !isRef(v)) return v;
      const h = { __proto__: null, k, get };
      // 1: an object literal - each function its properties hold (its methods, getters, setters); 2: a class - itself, its statics and the
      // methods of its prototype; 0: the function itself. Only own data and accessors of what was just made are read: no code of the core's runs
      const each = (o) => { const ks = ownKeys(o); for (let i = 0; i < ks.length; i++) { const d = ownDesc(o, ks[i]); if (!d) continue; if ('value' in d) { if (typeof d.value === 'function') hold(d.value, h); } else { hold(d.get, h); hold(d.set, h); } } };
      if (mode === 1) each(v);
      else { hold(v, h); if (mode === 2) { each(v); const pd = ownDesc(v, 'prototype'); if (pd && isRef(pd.value)) { hold(pd.value, h); each(pd.value); } } }
      return v;
    };
    if (v40) {
      const fnProto = gProto(() => 0), bind0 = fnProto.bind;
      // (a rest array and no spread: no iterator or setter of the core's runs here; its length is native bind's 1)
      const bind = { bind(...a) {
        const b = apply(bind0, this, a);
        const list = { __proto__: null, 0: this }, L = a.length;
        for (let i = 0; i < L; i++) list[i + 1] = a[i];
        hold(b, { __proto__: null, k: L + 1, get: (j) => list[j] });
        return b;
      } }.bind;
      defProp(bind, 'length', { value: 1, writable: false, enumerable: false, configurable: true });
      defProp(fnProto, 'bind', { value: bind, writable: true, enumerable: false, configurable: true });
    }
    // WHAT THE BUILT-INS ALLOCATE IS COUNTED TOO (kanban #4812, audit a20 wf20-d2-game-hosting-1, a way around #4453): the count saw only the
    // core's own syntax, so Array(65536).fill(x) - a call, not \`new\`, and a fill - made 512 KiB for no count at all, a v40 decide reached the
    // heap limit within one tick and V8's GC timing again decided on which seats it answered (#4215). In a version-40 core every element a
    // built-in makes is now charged on the same per-tick count (E: ELEMENTS_PER_ALLOC elements to one allocation), before it is made where the
    // size is known from the arguments, and string growth on the string count (grow) - so the bound, not the heap, refuses such a tick, alike
    // on every seat. Charged: the Array constructor (called or with \`new\`, also as Array.prototype.constructor and so as every species
    // result: map, slice, splice), Array.from / fromAsync (each element) / of, fill (its range, done here), concat (its arrays' lengths),
    // filter (its result), flatMap (each array its callback gives), toSorted / toReversed / with / toSpliced (the copy), flat (core-nest.js,
    // each element), and String.prototype.repeat / padStart / padEnd (the growth) and join (separators and string elements). Each argument the
    // charge reads is converted once here and handed on converted, so a valueOf cannot answer the charge one size and the built-in another.
    if (v40) {
      const Arr0 = Array, AP = Arr0.prototype, SP = String.prototype, trunc = Math.trunc, MAXL = 9007199254740991, Obj = Object, TE = TypeError, PX = Proxy;
      const toLen = (v) => { const k = +v; return k > 0 ? (k === Infinity ? MAXL : trunc(k) < MAXL ? trunc(k) : MAXL) : 0; };
      const toInt = (v) => { const k = +v; return k !== k ? 0 : (k === Infinity || k === -Infinity ? k : trunc(k)); };
      const rel = (v, len) => { const k = toInt(v); return k < 0 ? (len + k > 0 ? len + k : 0) : (k < len ? k : len); };
      // the length of an array read without running a getter of the core's (an array's length is its own data property); anything else: -1
      const arrLen = (o) => { if (!isArr(o)) return -1; const d = ownDesc(o, 'length'); return d && typeof d.value === 'number' ? d.value : -1; };
      const put = (o, k, f) => { const d = ownDesc(o, k); defProp(f, 'length', { value: d.value.length, writable: false, enumerable: false, configurable: true });
        defProp(o, k, { value: f, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable }); };
      const elemsOf = (args) => (args.length === 1 && typeof args[0] === 'number' ? (args[0] >= 0 && args[0] === trunc(args[0]) ? args[0] : 0) : args.length);
      const ArrP = new PX(Arr0, { __proto__: null,
        apply: (t, self, args) => { E(elemsOf(args)); return apply(Arr0, self, args); },
        construct: (t, args, nt) => { E(elemsOf(args)); return construct(Arr0, args, nt === ArrP ? Arr0 : nt); } });
      defProp(globalThis, 'Array', { value: ArrP, writable: true, enumerable: false, configurable: true });
      defProp(AP, 'constructor', { value: ArrP, writable: true, enumerable: false, configurable: true });
      const from0 = Arr0.from, of0 = Arr0.of, fromAsync0 = Arr0.fromAsync;
      const each = (mapFn, thisArg) => function (v, i) { E(1); return mapFn === undefined ? v : apply(mapFn, thisArg, [v, i]); };
      put(Arr0, 'from', { from(items, mapFn = undefined, thisArg = undefined) {
        if (mapFn !== undefined && typeof mapFn !== 'function') return apply(from0, this, [items, mapFn, thisArg]);
        return apply(from0, this, [items, each(mapFn, thisArg)]); } }.from);
      if (typeof fromAsync0 === 'function') put(Arr0, 'fromAsync', { fromAsync(items, mapFn = undefined, thisArg = undefined) {
        if (mapFn !== undefined && typeof mapFn !== 'function') return apply(fromAsync0, this, [items, mapFn, thisArg]);
        return apply(fromAsync0, this, [items, each(mapFn, thisArg)]); } }.fromAsync);
      put(Arr0, 'of', { of(...items) { E(items.length); return apply(of0, this, items); } }.of);
      // fill, as ECMA-262 23.1.3.7 gives it, its range charged before the first element is written (strict: a refused write throws)
      put(AP, 'fill', { fill(value, start = undefined, end = undefined) {
        if (this === null || this === undefined) throw new TE('Array.prototype.fill called on null or undefined');
        const O = Obj(this), len = toLen(O.length);
        let k = rel(start, len);
        const fin = end === undefined ? len : rel(end, len);
        if (fin > k) E(fin - k);
        for (; k < fin; k++) O[k] = value;
        return O;
      } }.fill);
      const concat0 = AP.concat, filter0 = AP.filter, flatMap0 = AP.flatMap, join0 = AP.join;
      put(AP, 'concat', { concat(...items) {
        let n = arrLen(this); n = n < 0 ? 1 : n;
        for (let i = 0; i < items.length; i++) { const l = arrLen(items[i]); n += l < 0 ? 1 : l; }
        E(n);
        return apply(concat0, this, items);
      } }.concat);
      put(AP, 'filter', { filter(...a) { const r = apply(filter0, this, a); const l = arrLen(r); E(l < 0 ? 1 : l); return r; } }.filter);
      put(AP, 'flatMap', { flatMap(cb, thisArg = undefined) {
        if (typeof cb !== 'function') return apply(flatMap0, this, [cb, thisArg]);
        return apply(flatMap0, this, [function (v, i, o) { const r = apply(cb, thisArg, [v, i, o]); const l = arrLen(r); E(l < 0 ? 1 : l); return r; }]);
      } }.flatMap);
      const copying = (k, extra) => { const f0 = AP[k]; if (typeof f0 !== 'function') return;
        put(AP, k, { [k](...a) { const l = arrLen(this); E((l < 0 ? (this === null || this === undefined ? 0 : toLen(Obj(this).length)) : l) + extra(a)); return apply(f0, this, a); } }[k]); };
      copying('toSorted', () => 0); copying('toReversed', () => 0); copying('with', () => 0); copying('toSpliced', (a) => (a.length > 2 ? a.length - 2 : 0));
      // the strings: what the result has past the string it is made from, on the string count
      const strOf = (v, what) => { if (v === null || v === undefined) throw new TE('String.prototype.' + what + ' called on null or undefined'); return typeof v === 'string' ? v : \`\${v}\`; };
      const repeat0 = SP.repeat, padStart0 = SP.padStart, padEnd0 = SP.padEnd;
      put(SP, 'repeat', { repeat(count) {
        const S = strOf(this, 'repeat'), n = toInt(count);
        if (n >= 0 && n !== Infinity) grow(S.length * n - S.length);
        return apply(repeat0, S, [n]);
      } }.repeat);
      const pad = (k, f0) => put(SP, k, { [k](maxLength, fillString = undefined) {
        const S = strOf(this, k), L = toLen(maxLength), F = fillString === undefined ? ' ' : \`\${fillString}\`;
        if (L > S.length && F !== '') grow(L - S.length);
        return apply(f0, S, [L, F]);
      } }[k]);
      pad('padStart', padStart0); pad('padEnd', padEnd0);
      put(AP, 'join', { join(sep) {
        const l = arrLen(this);
        if (l < 0) return apply(join0, this, [sep]);
        const S = sep === undefined ? ',' : \`\${sep}\`;
        let n = l > 1 ? S.length * (l - 1) : 0;
        for (let i = 0; i < l && n <= limB; i++) { const d = ownDesc(this, i); if (d && typeof d.value === 'string') n += d.value.length; }
        grow(n);
        return apply(join0, this, [S]);
      } }.join);
    }
    const builtins = new WS();
    try { const keep = (v) => { if (v !== null && (typeof v === 'object' || typeof v === 'function')) { apply(wsAdd, builtins, [v]); const p = gProto(v); if (p !== null) apply(wsAdd, builtins, [p]); } };
      keep(globalThis);
      for (const k of ownKeys(globalThis)) { const d = ownDesc(globalThis, k); if (d && 'value' in d) { keep(d.value); if (d.value !== null && (typeof d.value === 'function' || typeof d.value === 'object')) { const pd = ownDesc(d.value, 'prototype'); if (pd && 'value' in pd) keep(pd.value); } } }
      keep([][Symbol.iterator]()); keep(new Map()[Symbol.iterator]()); keep(new Set()[Symbol.iterator]()); keep(''[Symbol.iterator]()); keep(/x/[Symbol.matchAll]('x'));
      const gf = function* () {}, agf = async function* () {}, af = async function () {}; keep(gf); keep(gf.prototype); keep(gProto(gf.prototype)); keep(agf); keep(agf.prototype); keep(gProto(agf.prototype)); keep(af); } catch { /* a built-in this node lacks: not kept */ }
    const stateSizeOf = (roots) => {
      let total = 0;
      const seen = new WS(), todo = { __proto__: null };
      let top2 = 0;
      const add = (k) => { total += k; if (total > STATE) { sticky = stateSaid; throw new RE(sticky); } };
      const val = (v) => {
        switch (typeof v) {
          case 'string': add(2 * v.length); return;
          case 'number': add(8); return;
          case 'boolean': case 'undefined': add(1); return;
          case 'symbol': add(8); return;
          case 'bigint': { const s = apply(bigToStr, v < 0n ? -v : v, [16]); add(8 * (mathCeil((s.length * 4) / 64) || 1)); return; }
          default:
            if (v === null) { add(1); return; }
            if (apply(wsHas, builtins, [v]) || apply(wsHas, seen, [v])) return;
            apply(wsAdd, seen, [v]); todo[top2++] = v;
        }
      };
      const prop = (o, k) => { let d; try { d = ownDesc(o, k); } catch { return; } if (!d) return; if ('value' in d) val(d.value); else { val(d.get); val(d.set); } };
      for (let i = 0; i < roots.length; i++) val(roots[i]);
      for (let i = 0; i < modules.length; i++) { const m = modules[i]; for (let j = 0; j < m.k; j++) { let v; try { v = m.get(j); } catch { continue; } val(v); } }
      while (top2 > 0) {
        const o = todo[--top2];
        // kanban #4592: what o closes over or binds, through the getter F or bind kept for it (a name still in its TDZ is skipped)
        const h = apply(wmGet, held, [o]);
        if (h !== undefined) for (let j = 0; j < h.k; j++) { let v; try { v = h.get(j); } catch { continue; } val(v); }
        // and a function is walked as an object: its own properties (a class's statics, its prototype) and its prototype - no longer 16 bytes flat
        let n = -1;
        if (typeof o !== 'function') {
        try { n = taLen(o); } catch { n = -1; } if (n >= 0) { add(n); continue; }
        try { n = abLen(o); } catch { n = -1; } if (n >= 0) { add(n); continue; }
        try { n = dvLen(o); } catch { n = -1; } if (n >= 0) { add(n); continue; }
        try { mapSize(o); n = 1; } catch { n = -1; }
        if (n >= 0) { add(16); apply(mapEach, o, [(v, k) => { val(k); val(v); }]); continue; }
        try { setSize(o); n = 1; } catch { n = -1; }
        if (n >= 0) { add(16); apply(setEach, o, [(v) => { val(v); }]); continue; }
        if (isArr(o)) {
          add(16);
          const len = ownDesc(o, 'length'), L = len && typeof len.value === 'number' ? len.value : 0;
          for (let i = 0; i < L; i++) prop(o, String(i));
          continue;
        }
        }
        add(16);
        let keys; try { keys = ownKeys(o); } catch { keys = []; }
        for (let i = 0; i < keys.length; i++) { const k = keys[i]; add(2 * (typeof k === 'string' ? k.length : String(k.description || '').length)); prop(o, k); }
        let p; try { p = gProto(o); } catch { p = null; }
        if (p !== null) val(p);
      }
      return total;
    };
    // at a mark and at the end of a replay or warm-run call (core-driver.js): below 40 nothing is walked
    const mark = (st, ns) => { if (!v40) return; if (sticky !== null) throw new RE(sticky); stateSizeOf([st, ns]); };
    return Object.freeze({ e, x, c, n, fits, deny, lift, drop, A, E, W, K, N, S, P, Q, U, T, R, M, F, tick, startBegins, mark, levelSeedBegins, counted,
      begin() { d = 0; tick(); }, over: () => sticky });
  })()`;
/** The depth count's lockdown for a core below version 40 (as before kanban #4453). */
export const DEPTH_LOCKDOWN = depthLockdown(false);
