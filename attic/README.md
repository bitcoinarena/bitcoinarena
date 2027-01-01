# Retired files (kanban #5047, review 1214)

Kept for their history only: nothing runs them, no release archives them, and none of them may be started again as they are.

- `deploy.sh`, `monitoring/`: the Unity-era deploy (it published the frozen Unity build) and its monitor; `monitoring/deploy-core.sh` called a
  unity-proto path that no longer exists.
- `deploy/daily/`: the Daily's keeper and its units. `keeper.sh` called `deploy-core.sh` with no project and could publish an old
  `$D/page` over the live testnet site; `install.sh` copied packages/core and packages/protocol, which no longer exist.
  No daily unit of these scripts was found enabled on the seat host or the test machine on 2026-12-14.
- `tools/rename/`, `apps-patches/`: finished one-off renames and an applied app patch.
- `tools/release/build-linux.sh`: replaced by `tools/release/build-release.sh <version> linux <arch> <out>`.
- `workflows/core.yml` (kanban #5065): the deterministic-core workflow for packages/core and packages/protocol on branch master - none of
  them exist any more; `.github/workflows/ci.yml` runs the suites now.
- `tests/objective-markers.test.js` (kanban #3919): read the three markers of a running Next Block inside the lobby page (`?game=nextblock`). Since the lobby between
  tap and game went (ruling of 2026-12-22) that page never holds a running game; the markers are looked at in the version's own live round.
