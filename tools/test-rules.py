#!/usr/bin/env python3
# SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
# Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
# NOTES ON SLOW OR CHANCE-RED PATTERNS IN NEW TESTS (kanban #7772), read from the lines a change adds. Notes, not a gate: they never fail a run,
# and a pattern can be right where it stands. `change:` lines name what goes red by chance or costs time on every run:
#   - a fixed wait of 300 ms or more: wait for the event itself, with an end, or move the clock;
#   - an assertion on elapsed time: a busy machine breaks it with no bug, so count the work instead;
#   - a game's trial taken for a verdict: cut off by a slow machine it answers `outOfTime`, which says nothing about the game, so ask again;
#   - a new test file of 20 lines or more with 60 % of them in another file of its folder: extend that one.
# `look:` lines are questions for whoever reviews the change:
#   - every other new test file;
#   - a case that expects nothing to happen: it is also green when the action never ran;
#   - a test that reads source text: it checks how the code is written, not what it does;
#   - a change in one of the two biggest files: a rule moved out into a function of its own can be tested without a seat or a browser.
#     python3 tools/test-rules.py <base> <head>
import os, re, subprocess, sys, traceback

TEST = re.compile(r'(\.test\.m?js$|/test/.*\.m?js$)')
WAIT = re.compile(r'(?:\bsleep|\bdelay|\bwait|setTimeout\s*\(\s*(?:r|res|resolve|ok|done))\s*[(,]\s*(\d[\d_]{0,15})\s*\)')
CLOCK = re.compile(r'assert.*(?:Date\.now\(\)|performance\.now\(\)|\belapsed|\btook\b|\w*[a-z]Ms\b|\bms\b)[^;]*(?:<|>)\s*[\d_]+')
NOTHING = re.compile(r'assert[.\w]*\(.*(?:\.length|\bcalls|\bcount\w*|\bseen\w*|\bsent\w*)\s*,\s*0\b|deepEqual\([^,]+,\s*\[\]')
CALL = re.compile(r'(?<![\w$])(?:verifyPackage|trialRun|loadInstalled)\s*(?:\?\.\s*)?\(')
DECLARED = re.compile(r'\bfunction\s+(?:verifyPackage|trialRun|loadInstalled)\s*\(')
INSTALL = re.compile(r'/owner/plugins/install\b')
AGAIN = re.compile(r'\b(?:askedAgain|startedAgain)\s*\(')


def bare(text, strings=False):
    """The source with its comments blanked, and with `strings` False its strings and regular expressions too; code in `${}` stays, lines stay."""
    out, i, n, holes, depth = list(text), 0, len(text), [], 0
    def blank(a, b):
        for k in range(a, min(b, n)):
            if out[k] != '\n': out[k] = ' '
    def template(i):   # from inside a template to its end, or to the code of its next hole
        a = i
        while i < n and text[i] != '`' and text[i:i + 2] != '${': i += 2 if text[i] == '\\' else 1
        if not strings: blank(a, i)
        if text[i:i + 2] == '${': holes.append(depth); return i + 2
        return i + 1
    while i < n:
        c, two = text[i], text[i:i + 2]
        if two in ('//', '/*'):
            e = text.find('\n' if two == '//' else '*/', i + 2); e = n if e < 0 else e + (two == '/*') * 2
            blank(i, e); i = e
        elif c in '\'"':
            e = i + 1
            while e < n and text[e] not in (c, '\n'): e += 2 if text[e] == '\\' else 1
            if not strings: blank(i + 1, e)
            i = e + 1
        elif c == '`': i = template(i + 1)
        elif c == '/' and re.search(r'(?:^|[(,=:\[!&|?{};+\-*%~^<>]|\b(?:return|typeof|case|in|of|await|yield))$', ''.join(out[max(0, i - 200):i]).rstrip()):
            e, group = i + 1, False
            while e < n and text[e] != '\n' and (group or text[e] != '/'):
                if text[e] in '[]': group = text[e] == '['
                e += 2 if text[e] == '\\' else 1
            if not strings: blank(i + 1, e)
            i = e + 1
        else:
            if c == '{': depth += 1
            elif c == '}':
                if holes and holes[-1] == depth: holes.pop(); i = template(i + 1); continue
                depth -= 1
            i += 1
    return ''.join(out)


def takes_trials(code, said):
    """The line numbers that take a trial's answer: a call of one of the three, or an install at a seat; not where a test hands in its own trial."""
    return {k for k, (c, s) in enumerate(zip(code.split('\n'), said.split('\n')), 1)
            if (CALL.search(DECLARED.sub('', c)) or INSTALL.search(s)) and not re.search(r'\btrial: (?!trialRun\b)', c)}


def asked_again(text):
    """The line numbers inside a call of the helper (its brackets counted), and those with `outOfTime`, or a loop whose condition reads `.late`
    (a start asked again by hand), on them or on one of the next five. `.late` outside a loop's condition is no asking again."""
    held = set()
    def close(i):   # the end of the bracket opened just before i
        deep = 1
        while i < len(text) and deep: deep += {'(': 1, ')': -1}.get(text[i], 0); i += 1
        return i
    line = lambda i: text.count('\n', 0, i) + 1
    for m in AGAIN.finditer(text): held.update(range(line(m.start()), line(close(m.end())) + 1))
    for k, l in enumerate(text.split('\n'), 1):
        if 'outOfTime' in l: held.update(range(k - 5, k + 1))
    for m in re.finditer(r'\bwhile\s*\(', text):
        if re.search(r'\.late\b', text[m.end():close(m.end())]): held.update(range(line(m.start()) - 5, line(m.start()) + 1))
    return held

SOURCE = re.compile(r'readFile(?:Sync)?\s*\([^;]*(?:/src/|\.html\b)')
BIG = {'packages/arena-node/src/server.js': 'serve()', 'src/arena-ui/index.html': 'index.html'}


def line_notes(diff, read):
    """(change, look): the notes on the added lines of a `git diff -U0`; `read(path)` gives a file's whole text after the change."""
    change, look, big, held = [], [], set(), {}
    file, n, removed, added = None, 0, 0, 0   # the last two: lines the hunk still has. Only outside a hunk is a line a header
    for l in diff.split('\n'):
        if not removed and not added:
            if l.startswith('+++ '): file = l[6:].removesuffix('\t') if l.startswith('+++ b/') else None   # git ends a name with a space in it with a tab
            elif m := re.match(r'@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@', l): removed, n, added = int(m[1] or 1), int(m[2]) - 1, int(m[3] or 1)
        elif l.startswith('-'): removed -= 1
        elif l.startswith('+'):
            n += 1
            added -= 1
            if not file: continue
            if file in BIG and l[1:].strip() and file not in big:
                big.add(file)
                look.append(f'{file} changes: is the touched rule taken out of {BIG[file]}, unchanged, with its test moved down?')
            if not TEST.search(file) or l[1:].lstrip().startswith('//'): continue
            w = WAIT.search(l)
            if w and int(w[1].replace('_', '')) >= 300: change.append(f'{file}:{n} waits a fixed {w[1]} ms: wait for the event, or move the clock')
            if CLOCK.search(l) and not re.search(r'\bcpuMs\b', l): change.append(f'{file}:{n} asserts a time: count the work instead')
            if CALL.search(l) or INSTALL.search(l):
                if file not in held:
                    text = read(file)
                    code = bare(text)
                    held[file] = takes_trials(code, bare(text, strings=True)) - asked_again(code)
                if n in held[file]: change.append(f'{file}:{n} takes a trial for a verdict: ask by askedAgain or startedAgain (arena-node/test/asked-again.js), and match the reason')
            if SOURCE.search(l): look.append(f'{file}:{n} reads source text: does the test RUN that code? Text alone only for a build check')
            if NOTHING.search(l): look.append(f'{file}:{n} expects nothing: is it shown that the action ran?')
    return change, look


def code_lines(text):
    return [x.strip() for x in text.split('\n') if x.strip() and not x.strip().startswith('//')]


def file_note(path, text, others):
    """(repeats, note) on a new test file; `others`: path -> the set of code_lines of each test file its folder had before."""
    mine, best = code_lines(text), (0, '')
    for other, have in others.items():
        best = max(best, (sum(x in have for x in mine) / max(1, len(mine)), other))
    repeats = best[0] >= .6 and len(mine) >= 20
    share = f'{best[0]:.0%} of its lines are in {os.path.basename(best[1])}' if best[1] else 'first test in its folder'
    return repeats, f'{path} is new; {share}' + (': extend that one' if repeats else '')


def plain(line):
    """A line for the log: names and texts of a change can neither start a new line nor give the runner a command (`::error::`, `##[error]`)."""
    line = ''.join(c if c.isprintable() else '?' for c in line)[:500]
    return re.sub(r'#(?=#\[)', '# ', re.sub(r':(?=:)', ': ', line))


def summary(notes, total, most=200):
    """The job summary, which GitHub drops whole when it is over 1 MB: the first notes, and how many are left out."""
    left = [f'{len(notes) - most} more notes are in the log of this step'] if len(notes) > most else []
    return '\n'.join(['### Notes on new tests (they fail nothing)', '````text', *notes[:most], *left, total, '````', ''])


def main(base, head):
    def git(*args, given=''):
        out = subprocess.run(['git', '-c', 'core.quotePath=false', *args], input=given.encode(), capture_output=True, check=True).stdout
        return out.decode('utf-8', 'replace')   # not text=True: that makes a line end of every carriage return
    span = f'{base}...{head}'
    read = lambda path: git('show', f'{head}:{path}')
    change, look = line_notes(git('diff', '-U0', span), read)
    folders = {}   # read once each: the largest holds thousands of files
    for path in git('diff', '-z', '--name-only', '--diff-filter=A', span).split('\0'):
        if not re.search(r'\.test\.m?js$', path): continue
        folder = os.path.dirname(path)
        if folder not in folders:
            rows = [x.split('\t', 1) for x in git('ls-tree', '-z', base, *([folder + '/'] if folder else [])).split('\0') if x]
            old = [(name, kind.split()[2]) for kind, name in rows if ' blob ' in kind and name.endswith(('.test.js', '.test.mjs'))]
            texts = re.split(r'^[0-9a-f]{40} blob \d+\n', git('cat-file', '--batch', given='\n'.join(blob for _, blob in old)), flags=re.M)[1:]
            folders[folder] = {name: set(code_lines(x)) for (name, _), x in zip(old, texts)}
        repeats, note = file_note(path, read(path), folders[folder])
        (change if repeats else look).append(note)
    files = git('diff', '-z', '--name-only', span).count('\0')
    change, look = [plain(f'change: {x}') for x in change], [plain(f'look: {x}') for x in look]
    total = f'test-rules: {len(change)} to change, {len(look)} to look at, in {files} changed files'
    print(*look, *change, total, sep='\n')
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as f: f.write(summary(change + look, total))


if __name__ == '__main__':
    if len(sys.argv) != 3: sys.exit('usage: test-rules.py <base> <head>')
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    try: main(*sys.argv[1:])
    except Exception as e:
        said = traceback.format_exc() + (getattr(e, 'stderr', None) or b'').decode('utf-8', 'replace')
        print(*map(plain, said.split('\n')), sep='\n')
        sys.exit(1)
