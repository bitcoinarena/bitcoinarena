# Proving a new game version on a devnet (kanban #5126)

The owner's rule (2026-12-16): a new game version goes on the seats only after its own hosted client has played a real
round against a copy of the live seat tree, through the real login page, in Chrome and WebKit, with a paid order
confirmed, the game played and a result signed. This directory holds the scripts that do it. This file is the recipe.

Nothing here is published or touches a live seat. The devnet runs on 127.0.0.1 on a test machine; the browser
contexts block every live host.

## What runs

| Part | Tool | Notes |
|---|---|---|
| chain, 7 seats, federation (7 guardians, 5 of 7), 3 lnd, 2 gateways | `tools/devnet.mjs up` | see `devnet-plan.mjs` for the ports (`DEVNET_BASE_PORT`) |
| TLS in front of every seat and both gateway APIs | `tools/devnet-tls-proxy.mjs` (started by `up` when `DEVNET_TLS_DIR` is set) | the login page and the bundle allow only `https:`/`wss:` and refuse an `http://` node or gateway from an `https://` page. A devnet CA and certificate are made once into `DEVNET_TLS_DIR`. Seat fronts: node port + `DEVNET_TLS_OFFSET` (100); gateway fronts: gateway API + 240 |
| the seats run a copy of the live seat tree | `devnet.mjs move <n> <copy>/packages/arena-node <custody bin dir>` for n = 1..7 | copy `packages/`, `apps.lock.json`, `apps.files.json`, `VERSION`, `COMMIT` of the live tree, then lay the version's roll stage over it (exactly the files the roll adds) |
| the page bundle the seats serve | `tools/devnet-page-build.mjs <live app dir> <out> <devnet federation id> <key dir>` and `ARENA_APP_DIR=<out>` | the live bundle with one change: the devnet federation on the client's known-good list (else the lobby offers no paid round). The sums are signed by a key made for the devnet, never a release key |
| the login page | `tools/devnet-login-page.mjs <arena-verify checkout> [port] [seats] [devnet page key] [devnet bundle dir]` | the live login.html with two constants changed: the network (regtest) and the test-build signer (the devnet page key). The changed inline script's CSP hash is recomputed. `arena-client.js` is served from the devnet bundle (`DEVNET-CHANGED`) |
| the browsers | `devnet-prove/updown.mjs <chromium\|webkit> <out> [probe\|a-order\|play]` | two new wallets through the real login flow, each funded with a Lightning deposit paid by a devnet lnd (`fund.mjs`), then the game in the lobby |

Environment for the scripts: `PLAYWRIGHT_CORE` (the playwright-core module), `DEVNET_BASE_PORT`, `DEVNET_TLS_OFFSET`,
`DEVNET_LOGIN_PORT`, `LND_BIN`, `DEVNET_DIR`. `DEVNET_ALLCONSOLE=1` logs the whole page console, `DEVNET_NETLOG=1` the
failed requests. `DEVNET_TLS_DUMP=<dir>` makes the TLS proxy keep every POST /handout (body and headers).

## Order of steps

1. Seats need Node 24.22.3 or 24.24.0 (runtime-pin). Custody binaries (`fedimintd`, `arena-stake-lock`, `gateway-cli`, `gatewayd`)
   in `FEDIMINT_BIN`; lnd and lncli in `LND_BIN` (the lnd release archive, its sha checked against the release manifest).
2. `DEVNET_APPS` must list every version of the game: a version is hosted only when its parent manifest is held.
3. `devnet.mjs up` with `DEVNET_TLS_DIR` set. Mine until the bonds are 1008+ blocks deep: the login page needs sync
   servers (`sync-book.js SYNC_CENSUS_BLOCKS`).
4. Build the devnet page bundle and start the login page with the devnet page key.
5. Open rounds through the runner's control door (`POST /open-paid?game=...`). The login page checks the census only
   against a listed round, so keep at least one open round on the devnet. A round appears in the lobby from its start time.
6. After moving the seats to the live tree copy, wait until every seat names the federation's reserve key
   (`GET /reserves`, `reserveKey`) before opening an Up or Down round: a seat without it refuses the round, and the
   page then hands the handout again with its lock (see below).
7. Run `updown.mjs` in Chrome, then in WebKit.

## Measured 2026-12-16 (v32, game 20e9a9e0, on a test machine)

| Step | Result |
|---|---|
| login page test build, real flow (trust, home base, new wallet, words later) | passes: "census checked against the chain: height 270", new wallet, the seat's `/site/` lobby (UI 2026.2.0-rc.5) |
| Lightning deposit of 10,000 sat into a new wallet | passes: 10 to 70 s from payment to balance |
| Up or Down tile -> the v32 hosted client framed in the same tab | passes: `/play/<round>` frame, 0 new pages, price to beat and BTC price shown |
| order confirmed in the lobby | the lobby asks "buy Up, 100 shares at a price of at most 0.5, until it fills or you cancel it. The most you can lose: 51 sat." and the stake lock is made |
| order placed, cancel, second wallet fills, result signed | **not reached**: see the open blocker |
| drawn attestors | a devnet round (e3ced1b2) was attested "Down" by 7 of 7 drawn seats. The v32 manifest names no attestor keys (`attestors []`, `attestDraw` 7 / 5), so no attestor keys and no test manifest are needed |

### Open blocker: the devnet's custody is not the live custody

After the stake lock, the page posts the handout again with the lock in `x-arena-stake-lock`. Every seat of the live
tree copy answers `400 (Cannot read properties of undefined (reading 'length'))`, and the order stays at "Placing your
order". The lock the page made is the arena-lock form (`claimKeys`, 7 seat keys, threshold 5), because the devnet's
federation runs the newer custody build with the arena-lock module. The live seat code's `stakeLockMadeFor` reads only
the older form (`fields.claimPk`), and `toHex(undefined)` throws. The live guardians run an older, patched custody build,
so live pages make the older lock and the live seats do not log this error.

A devnet that copies live therefore also needs the live custody version, built for the test machine. Until then, the
same throw is a latent seat bug: once the live federation moves to the arena-lock custody, a paid order whose handout
is posted again with its lock would likely hit it in every game. It needs its own ticket and a regression test (a handout re-posted with a `claimKeys` lock).
