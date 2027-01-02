# JavaScript checks

Use Node 24. From the repository root, install once into this tool's own directory and run the checks.

```sh
npm --prefix tools/quality ci --ignore-scripts --no-audit --no-fund
npm --prefix tools/quality run check -- HEAD
```

With HEAD as the base the command checks local changes, including staged and
untracked files. To check a branch, replace HEAD with the merge base of the
branch and its target. The CI checks job uses the first parent of the checked
out commit. On a pull request that compares the proposed merge to its target.
For a direct push this covers the last commit only.

- ESLint checks added or edited lines in JavaScript under the Arena packages'
  src, test and tools directories, the top-level tools directory and the
  browser UI. New files are checked in full. Syntax errors anywhere in a
  touched file fail the check. Generated bundles and vendored sources are
  excluded by path in lint.js. No formatting rules run.
- In tests, await an observable condition with a deadline instead of a fixed
  sleep. The timing rule flags direct waits of at least 300 ms, simple Promise
  timers and assertions comparing elapsed wall time to a numeric limit. For
  tests of real timing behavior, explain the exception on the preceding line
  with `// arena-timing: reason`. The old
  tools/test-rules.py report is available manually only.
- TypeScript checks the full modules listed in tsconfig.json on every run
  without emitting files. The pilot covers census medians, market code
  validation and release checksum parsing. Extend the list with modules
  that pass the check, adding JSDoc for parameters where inference is weak.
  Implicit any is still allowed.

Run individual steps with `npm --prefix tools/quality run lint -- HEAD`,
`npm --prefix tools/quality run typecheck` or `npm --prefix tools/quality test`.

## Rule changes

Only the explicit rules in rules.js and the type checks in tsconfig.json
block CI. No recommended presets, warning reports or formatting checks run.
Agree on additions or removals before changing the list. Include both a
failing example and a nearby example that must pass.
