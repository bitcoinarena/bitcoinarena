## New game versions: update your node to keep being drawn

This release carries a new version of each game:

- Next Block version 9 (game id `9db73c4e`)
- Rock Paper Scissors version 15 (game id `bb105b55`)
- Bitcoin Up or Down version 27 (game id `264ff2c6`)

Each new version has the same rules as the one before it. The cores, configs, clients, stakes and payouts are all the same. Only the game id is new.

**Why:** a round's committee is drawn only from nodes whose bonded advertisement lists the round's game id. Many bonded nodes stopped running and are still drawn, so rounds fail when too many of the drawn nodes do not answer. Rounds of the new versions draw only from nodes that host them. Once the new versions are live, the daily rounds are posted for them.

**What to do:**

1. Install this release. Automatic app updates bring the new game packages to a running node, but an older release does not know the new versions' terms: Rock Paper Scissors' one committee per table, Up or Down's attestation period and Next Block's shared world. Without this release your node would serve them wrongly.
2. Update through the owner page's updater, not only the app switch. When it moves your node into this release, the updater posts an update of your bond's advertisement that names the new game ids. This is one small transaction from the node wallet, so keep a little testnet4 coin there. A node set up by hand (ARENA_BOND_CLI) posts the same update by itself within 10 minutes of loading the new versions.
3. Check the owner page: under Apps, each game shows its new version.

A node that does not update is not drawn for rounds of the new versions. Its bond and the rounds it already played are not affected.
