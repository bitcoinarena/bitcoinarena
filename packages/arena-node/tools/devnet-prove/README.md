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

Devnet: 7 seats from a copy of the live seat tree (2026.2.0-rc.5, 4da440be + hot patches) with the v32 roll stage, the live custody
(below), `ARENA_TEST_NAMED_CLAIM_HEIGHT` set, the page built with `--as-testnet4`. Round 797bd3af, window 15:15-15:30Z, two new wallets.

| Step | Chrome | WebKit |
|---|---|---|
| login page test build, real flow (trust, home base, new wallet, words later) | passes, census checked at height 283 | passes |
| Lightning deposit of 10,000 sat into each wallet | passes, 12-15 s from payment to balance | **blocked** on a ws:// devnet: the wallet never opens; passes on the wss devnet (see below) |
| Up or Down tile -> the v32 client framed in the same tab | passes, price to beat and BTC price shown, 0 new pages | - |
| A: limit order buy Up 100 shares at 0.50, confirmed in the lobby | "Order placed" 1 s after Confirm | - |
| A: cancel shown and used | "No open orders" 1 s after Confirm, the stake came back | - |
| A: the order again; B: buy Down at market (at most 0.60) | both placed; the seats' book: one batch fills both (Down 0.60 / Up 0.40) | - |
| window end, result | "Down", signed by 7 of 7 drawn seats (attestors: `attestDraw` 7/5, no attestor keys) | - |
| settlement and payout | ACCEPTED: 2 loser locks claimed (151,000 msat), 1 winner paid, winnings plan signed by 7 of 7; B 9,900 -> 10,049 sat, A 10,000 -> 9,949 sat | - |
| new tabs | 0 | - |

Screenshots and `result-chromium.json` are kept in the run's out directory on the test machine.

Observed (not a failure): a round is listed and its client takes an order before its window opens, and the seats refuse that order
("that market opens at 15:15 … it takes no pick before its window"). The client says so ("Order not placed: …"), and nothing is paid.

### WebKit on the devnet

WebKit refuses `ws://` from an `https://` page as mixed content. Chrome lets `127.0.0.1` through. A devnet whose guardians answer at
`ws://127.0.0.1:<port>/guardian` therefore opens no player wallet in WebKit. What was measured on the way to wss guardians:

- The page's wallet (the wasm lock client) dials the guardians named in the federation's config (`api_endpoints`), not those in the
  invite and not the seats' advert. Measured: joined through an invite that named only `wss://` fronts, it then dialled all seven
  `ws://` config addresses. So the config itself must name wss guardians.
- The live custody binaries (fedimintd, fedimint-cli, gatewayd, stake-lock) reach guardians through rustls with the built-in public
  roots (webpki-roots). `SSL_CERT_FILE`/`SSL_CERT_DIR` are not read, and no trust store setting reaches them (fedimint-cli:
  "invalid peer certificate: UnknownIssuer", while the macOS trust evaluation accepted the same chain). They reach wss guardians
  only through `FM_WS_API_CONNECT_OVERRIDES` (front -> local door), as live seats do. fedimint-cli does not read that variable.
- The TLS fronts serve the whole chain (leaf, then CA): with the leaf alone the macOS trust evaluation finds no issuer.

`DEVNET_GUARDIAN_WSS=1` (with `DEVNET_TLS_DIR`) makes `devnet.mjs up` build that devnet:
- every guardian is named at `wss://127.0.0.1:<port + DEVNET_TLS_OFFSET>/guardian` (config, invite, seat advert);
- every part gets `FM_WS_API_CONNECT_OVERRIDES` to the local doors;
- the clients are joined with the stake-lock binary;
- the gateways are registered over the guardians' own websocket API (`module_<lnv2>_add_gateway` with the admin password), not with
  fedimint-cli. Measured: config names `wss://127.0.0.1:14200/guardian` and so on, 7 of 7 guardians up, 2 gateways registered at each.

The WebKit context also needs the devnet CA. The browser contexts set `ignoreHTTPSErrors`. On macOS, the owner approved this
(2026-12-16):
- a separate test keychain in the user account, holding only the devnet CA;
- that CA trusted for SSL only, in the user trust settings. The system keychain was not touched, and no other certificate was
  trusted.
Every command is logged with its time and exit code in `keychain-steps.log` beside the devnet.

```
security create-keychain -p <pw from a 0600 file> ~/Library/Keychains/<test keychain>
security import <tls dir>/ca.pem -k ~/Library/Keychains/<test keychain> -t cert
security list-keychains -d user -s ~/Library/Keychains/login.keychain-db ~/Library/Keychains/<test keychain>   # only during the round
security add-trusted-cert -r trustRoot -p ssl -k ~/Library/Keychains/<test keychain> <tls dir>/ca.pem
#   ^ needs the password prompt on the machine's own screen (over ssh: "no user interaction was possible"); the owner ran it
```

Undo, after the round:

```
security list-keychains -d user -s ~/Library/Keychains/login.keychain-db              # search list back to the login keychain only
security remove-trusted-cert <tls dir>/ca.pem                                         # the user trust setting; needs the prompt on screen
mv ~/Library/Keychains/<test keychain> ~/Library/Keychains/<test keychain>.aside-5126   # moved aside, never deleted
security trust-settings-export <file>; plutil -p <file> | grep -c <CA sha1>            # check: 0 (dump-trust-settings hides certificates no keychain holds)
```

#### Measured 2026-12-16 on the wss devnet (`DEVNET_GUARDIAN_WSS=1`), v32, no CSP bypass

Devnet as above: live seat tree copy plus the v32 stage, live custody, new federation c4f5c66b with every guardian at a wss front.
Two new wallets per engine. WebKit ran round dff4fd34 (window 17:00-17:15Z); Chrome ran round abc18630 (17:15-17:30Z) on the same
devnet afterwards.

| Step | WebKit | Chrome |
|---|---|---|
| login page test build, real flow, census checked | passes, height 270 | passes, height 270 |
| Lightning deposit of 10,000 sat into each wallet | passes, 3-5 s | passes, 8-9 s |
| Up or Down tile -> the v32 client framed in the same tab | passes | passes |
| A: limit order buy Up 100 shares at 0.50, confirmed in the lobby | placed, about 1 s | placed, about 1 s |
| A: cancel shown and used | cancelled, about 1 s | cancelled, about 1 s |
| A: the order again; B: buy Down at market (at most 0.60) | both placed; batches signed by 7 of 7 seats | both placed; batches signed by 7 of 7 seats |
| balances after the orders | A 9,949 sat, B 9,900 sat | A 9,949 sat, B 9,900 sat |
| window end, result | "Up", attested by 7 of 7 drawn seats | "Down", attested by 5, 6, then 7 of 7 drawn seats |
| settlement | ACCEPTED: 2 loser locks claimed (151,000 msat), 2 qualifiers paid (151,000 msat) | ACCEPTED: 2 loser locks claimed (151,000 msat), 1 qualifier paid (151,000 msat) |
| payout in the wallets | A 9,949 -> 10,075 sat (won), B 9,900 -> 9,923 sat (unfilled part back) | B 9,900 -> 10,049 sat (won), A 9,949 sat |
| new tabs | 0 | 0 |

Screenshots (19 for WebKit, 19 for Chrome) and `result-<engine>.json` are kept in the run's out directory on the test machine.

Seen in both engines, about 300 times per run: the page's CSP refuses `http://127.0.0.1:<seat port>/bootstrap` and `/identity`. The page
asks the census endpoints of the devnet's seat bonds, which name the plain seat port. Nothing failed because of it: the login list names
the https fronts. On this devnet it is a gap in the bonds, not in the page. To do: bond the devnet seats at their https fronts.

Keychain, after the round:
- the search list is back to the login keychain only;
- the test keychain file is moved aside (`*.aside-5126`);
- the SSL trust setting for the devnet CA is still in place, to be taken away by the owner (`security remove-trusted-cert`, above).
`security dump-trust-settings` lists only certificates it can find in a keychain. Check with `security trust-settings-export <file>`
instead: after the undo, the CA's SHA-1 must be gone from the file.

### The devnet must lock as live does

Two things made the first devnet differ from live, and both are set now:

1. **The custody.** The devnet's federation and seats run the live custody, not the release line's:

   | Binary | Source | sha256 |
   |---|---|---|
   | fedimintd (darwin-arm64) | release `custody-328fc346`, fork commit 328fc3466a6, the build live `fedimintd-4011` comes from (its linux-x64 sha 46af63ef9dabaf8be368ff472a585e917bdc9a97804bee4c3d3120e5fc389e66 is the binary all 7 live guardians run) | 898972dca2f39ea69c6a914654e971e59365d660eae8b0ef7685a64057db1d99 |
   | fedimint-cli (darwin-arm64) | release `custody-328fc346` | 1bb1c61f909590e0f8d853f91f974bd503bbd6c442c7ff2b5cd7e884d466611c |
   | stake-lock tool | a copy of the macOS arm64 build `blwp-stake-lock-1106` that live seats run (built with the linux bin-1106 on 2026-11-06; no source commit is recorded for it) | 8c502e4402410d82764fbd69340a841a4bce2cf0772948c8fe4c608fbc1b788f (the copy's sha equals the live file's) |
   | gatewayd (darwin-arm64) | release `custody-5fa01c5d` (fork 5fa01c5d7e6, upstream 0.12.2 + LNv2 gateway fixes). Live gateways run upstream gatewayd 0.12.2, which has no macOS build: the one deviation | e7bf5c7abeba4e594258b9c172289981cde006d7dfbfabc4e216866378650915 |

   The custody dir holds them under the names the tooling expects (`arena-stake-lock` is a link to the stake-lock copy).
   Each sha is checked against the release's `SHA256SUMS.custody` before use.

2. **The Arena-lock height.** Whether a round locks to an Arena lock (`claimKeys`) or a stock lock (`claimPk`) is decided by
   `NAMED_CLAIM_HEIGHT` in `arena-protocol/src/arena-lock.js` (mainnet 0, testnet4 null, regtest 0), by the page and the seats alike.
   Live testnet4 never makes Arena locks; a regtest devnet always does. So: the seats run with `ARENA_TEST_NAMED_CLAIM_HEIGHT=1000000000`
   (the regtest-only test switch), and the devnet page build is made with `--as-testnet4` (regtest's height set to null in
   `arena-client.js`). Other activation heights of that kind (CHAIN_CENSUS_SUM, STALL_SETTLEMENT, SETTLEMENT_ASK) are still 0 on
   regtest and null on testnet4. Page and seats agree on them, but they run newer rules than live.

### Seat bug found on the way (#5181)

With Arena locks (regtest without the switch, or any network past its height), a handout re-posted with its lock in
`x-arena-stake-lock` throws in `stakeLockMadeFor` (`server.js` 9743, `toHex(fields.claimPk)` with `claimPk` undefined). Every seat
answers `400 "Cannot read properties of undefined (reading 'length')"`, and the order stays at "Placing your order".
