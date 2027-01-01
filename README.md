# Bitcoin Arena

> **⬇ Run a node: [download the latest release](https://github.com/bitcoinarena/bitcoinarena/releases/latest)** (testnet4):
> Windows `bitcoin-arena-node-setup-*.exe` · macOS `bitcoin-arena-node-*.dmg` · Linux `bitcoin-arena-node_*.deb` · or the plain archives.
> All releases: [Releases](https://github.com/bitcoinarena/bitcoinarena/releases). Guide: [docs.bitcoinarena.io](https://docs.bitcoinarena.io/#run).

Bitcoin Arena is a set of games and prediction markets played for bitcoin on a **federated network**, with no central server. The nodes *are* the arena:

- they hold the rounds;
- they check every run and every outcome;
- they sign the results;
- their federations keep the players' stakes.

Anyone can run a node. A node posts a bond on Bitcoin, gets drawn onto rounds, and earns a share of every paid entry. It is checked by the other nodes in everything it signs; a node that cheats is slashed with the proof made public.

It runs on **testnet4** today.

## Play

| Game | Kind | What it is |
|---|---|---|
| **Tick Tock, Next Block** | skill, replayed | Drive a truck through the next Bitcoin block. Load mempool transactions, cross the price war front, deliver before time runs out. Every player gets the same block and seed, every node replays every run, and the top quarter of the qualified players share the losers' stakes (with four or fewer, the best run takes them all). A round every 90 seconds, free or for 100 sat. |
| **Rock Paper Scissors** | head to head | Commit a hidden move, reveal it, and the winner takes the pot. A new table every minute, for 100 sat, more when players are waiting. |
| **Bitcoin Up or Down** | prediction market | Will BTC be higher at the end of the 15-minute window? Seven nodes drawn for each round attest the price, 5 of 7 must agree. The market is an order book: you buy Up or Down, and the winning side is paid from the pot. 96 markets a day. |
| **Orange Pill Run** | daily, replayed | Run the previous day's Bitcoin chart as a platformer. Free to play, 5 attempts a day; your best run counts on the daily leaderboard. No prize. |

The game page is at [testnet.bitcoinarena.io](https://testnet.bitcoinarena.io). On its login page: a username and password, **Create my wallet** (12 words), **Restore with your 12 or 24 words**, or **Login with Nostr** (browser extension, signer app, secret key or a new account). Your stake is locked in a federation until the round settles. A **pocket** (protocol 42: a node's page gets only one entry's stake and fees, never your words or main balance) is on for every wallet you make on the login page in Chrome, Edge, Brave or Safari, on a computer, Android, iPhone or iPad; it opens in those browsers only. An older wallet, or one made in another browser, runs without it: the node's page gets that wallet.

**A new device, or a lost one:** sign in with the same wallet and it finds the winnings and stakes of your latest rounds by itself, up to about 6 days back: the nodes list their 500 newest rounds. Older rounds are only collected in the browser you played them in: open it once.

## Run a node

1. **Download** the package for your system from the [latest release](https://github.com/bitcoinarena/bitcoinarena/releases/latest) and open it. A small *Bitcoin Arena* window starts the installer and opens its setup page in your browser.
2. **Set it up** in the browser wizard. It tests each step before saving it:
   - **start:** a new node, a restore from your 24 words, or a Nostr key;
   - **chain:** your own Bitcoin Core (the wizard can install it), or an Electrum server;
   - **roles:** game / verify (with audit), settlement, custody, liquidity;
   - **apps:** the games your node hosts;
   - **24 words:** your node's keys and your wallet, and an emergency code;
   - **owner key:** the key of your words, or your Nostr key;
   - **public address:** direct, a Cloudflare tunnel, Tailscale Funnel, workers.dev or a temporary tunnel;
   - **install and start** the services;
   - **Lightning, the gateway and the federation**, for custody;
   - **the bond**, after you have read its rules.

   A first install also asks whether you trust a release publisher and take its updates automatically (see step 4).
3. **Manage it** with one command:

   | Command | What it does |
   |---|---|
   | `bitcoinarena status` | every service and what it answers |
   | `bitcoinarena start` / `stop` | starts or stops all services, in order |
   | `bitcoinarena doctor` | finds problems and names the fix |
   | `bitcoinarena restart lnd` | restarts one service, or all with plain `bitcoinarena restart` |
   | `bitcoinarena logs` | shows a service's log |
   | `bitcoinarena config` | shows and changes the settings (`bitcoinarena config get <key>`, `config set <key> <value>`, `config unset <key>`) |
   | `bitcoinarena update` | installs the newest signed release now (auto update checks every 30 minutes) |
   | `bitcoinarena open` | opens the owner page in your browser; `bitcoinarena dashboard` opens the node's dashboard |
   | `bitcoinarena owner-link` | the owner page's link for another computer |
   | `bitcoinarena nodes` | every Bitcoin Arena node on this machine: running or not, version, port, home |
   | `bitcoinarena add-nodes <n>` | sets up more nodes on this machine (testnet4), each with its own setup page; `bitcoinarena sign-in-all` signs in to all their owner pages at once |
   | `bitcoinarena sources` | the outside services the setup reads (Electrum servers, block APIs, faucets), as lists you can edit |
   | `bitcoinarena fallback` | the way to a peer this node cannot reach directly: other census nodes relay by default; `fallback warp` / `fallback tor` adds a local WARP proxy (proxy mode only) or Tor; `fallback off` allows direct connections only |
   | `bitcoinarena version` | the release this node runs |

   `bitcoinarena help` lists them all.

   Add `--verbose` (or `-v`) to any of them, or to `arena-install`, to see each step as it runs; `--debug` also shows full errors, failed answers and the programs it runs. Passwords, keys and seed words are never shown. For the node's own services: `bitcoinarena config set log_level debug`, then `bitcoinarena restart`.

   Until 2026.1.9.8 the command was `arenanode` and the node lived in `~/.arena-node`. `arenanode` still works (it runs `bitcoinarena`), and a node installed before stays in `~/.arena-node`; a new one goes in `~/.bitcoinarena`.

   Every setting is in one file, `arena.conf`. The owner page (`/dashboard/owner`, or [testnet.bitcoinarena.io/owner](https://testnet.bitcoinarena.io/owner/), signed with your owner key) shows the same services, plus the bond, earnings, updates and what is new in 2.0.
4. **Updates are automatic when you trust a release publisher.** The first install asks; Bitcoin Arena is one publisher among any number, and the owner page changes the list later. Without a publisher to follow, or with `auto_update=0` in `arena.conf`, the node never installs by itself. By hand: `bitcoinarena update`, or `arena-install --update <new release>` for a downloaded one. Each checks the release's signatures (at least 2 of a publisher's keys), backs the node up, and rolls back by itself if the new release does not come up.

Each paid entry pays **4 % to the nodes** (four pools: game/verify, settlement, custody, liquidity), **4 % to the developers** and **2 % to the protocol reserves**, a treasury the bonded nodes vote to spend. Bitcoin Up or Down pays 0.4 % / 0.4 % / 0.2 %.

The full guide, the node API and how to build your own game are at **[docs.bitcoinarena.io](https://docs.bitcoinarena.io)**.

## How it works, in one paragraph

A round is a signed contract. Players enter with a stake locked in a Fedimint federation (its guardians are nodes; testnet4's first federations have 7 each, 5 of 7 to move money, and a new one is founded by 10 nodes, 7 of 10) and play against a deterministic game core. A committee of 7 nodes, drawn by a fair lottery from the bonded nodes in the on-chain census, replays every input (or checks the attestors' signed outcome for a market). The result holds when 5 of the 7 sign the same one. Five of the seven must act: without five matching signatures a player's entry is void, his stake goes back to him and does not reach the winners. Up to two seats may fail or cheat without any effect; three that stay silent can undo a result, also for a loser they side with. A silent seat is not punished, because it cannot be told from one that is down. The federation then pays the winners from the locked stakes. Every rule is a protocol version: rounds carry the version they run on, and old and new versions run side by side (the newest is 42; the 2.0 rules start at 40, and 40 or higher is written into new rounds only once the nodes listing it meet every role's minimum and hold 80 % of the bonded capital, and a game's rounds move to it only when the client its version pins reads it; an operator can hold a version back with `advertise_up_to` in `arena.conf`). Protocol 42 adds the pocket, a committee-certified price sample per tick, the gateway's Lightning-key proof and node-signed guardian entries.

## Repository layout

| Path | What |
|---|---|
| `packages/arena-protocol` | the protocol: canonical encodings, contracts, census, sortition, payouts, reserves. Isomorphic JavaScript |
| `packages/arena-node` | the node (seat): rounds, entries, replay, signing, settlement, federations, the owner page |
| `packages/arena-client` | the player's half: joining, stake locks, the page's bundle, the login page |
| `packages/arena-web` | the pages in React 19: the owner page, the installer wizard, the dashboard, the explorer, markets, proposals, rounds |
| `packages/arena-sdk` | what a game imports from the Arena: manifests, hashes, donation sets, encodings |
| `packages/arena-installer` | the installer wizard, `bitcoinarena`, updates, services on Linux/macOS/Windows |
| `packages/nextblock` | Tick Tock, Next Block's deterministic core (integer arithmetic only) and plugin (placed by `tools/fetch-apps.mjs`) |
| `packages/rock-paper-scissors`, `packages/btc-updown` | the other games: decide adapters, signed manifests, clients (placed by `tools/fetch-apps.mjs`) |
| `packages/orange-pill-run` | a daily platformer on the previous day's BTC chart, free to play with a daily leaderboard (no prize); it lives in this repository |
| `packages/arena-attestor` | a market attestor: reads price sources, signs outcomes |
| `packages/arena-donor` | a developer's donation client |
| `src/arena-ui/` | the game page (testnet.bitcoinarena.io) and the login page (`verify.html`) |
| `src/website/` | the websites: homepage, docs (`src/website/docs`, built by `gen-docs.py`), API reference, explorer |
| `deploy/` | the testnet site's deploy and the release channel |
| `tools/release/` | the release build (`build-release.sh`), the installer packages (`package.sh`, `package-mac.sh`) and signing |
| `tools/` | `fetch-apps.mjs` and `pin-apps.mjs` (the apps), `test-tmp.mjs` (the test runner's wrapper), `manifest-v40*` and `devnet-v40/` (the 2.0 game manifests), `hosted-games/` and `hosted-nextblock/` (the clients a node serves at `/play`) |
| `apps.lock.json`, `apps.files.json` | the apps' pinned commits, and the files a node downloads of each |
| `e2e/` | end-to-end flows on a private devnet (`run.mjs`, `flows/`), with their inventory and last report |
| `test-vectors/` | protocol test vectors (`protocol/`) and the BIP 327 MuSig2 vectors |
| `docs/` | notes: state machines, compatibility checks, market creation and sources, platform research |
| `legacy/` | the original browser game's leftover files and stage page scripts, kept for history; nothing builds or serves them |
| `multiplayer_p2p.md`, `FEDERATION.md` | the specification |

Tick Tock, Next Block's Unity WebGL client (input and rendering only; outcomes come from the core) lives in its own repository, `bitcoinarena/arena-app-next-block`. The original single-player browser prototype is described in [its notes](legacy/docs/original-browser-prototype.md); what is left of its files is kept in `legacy/` for history and is not built or served.

## License

The **Bitcoin Arena License 1.0** ([LICENSE](LICENSE)) covers everything here: the protocol, the nodes, the installer, the UI and the
games. In short: **everything is allowed, except replacing the original protocol developers.** Use, copy, change, sell and fork it
as with MIT; a fork keeps the **network id** (it stays on the same network) and the **network's donation set** (every round still pays
the original protocol developers). That set changes only by updates signed with the donation authority key; a game's own donation
set belongs to its developers.

## Develop

The apps Next Block, Rock Paper Scissors and Up or Down are not in this repository: each is its own repository, pinned in `apps.lock.json` (Hello World, the docs' sample, is optional and skipped where it cannot be read). Place them once after a clone, and again when a pin moves (`npm test` also places a missing one):

```
node tools/fetch-apps.mjs
```

Each package's tests run with Node.js 24. A whole package, or one file:

```
cd packages/arena-node && npm test
cd packages/arena-node && node ../../tools/test-tmp.mjs --experimental-test-module-mocks --test --test-timeout=120000 test/<file>.test.js
```

`tools/test-tmp.mjs` gives a run its own temporary folder and its own node home, so the tests never read a real node on the machine, and removes the folder afterwards. `--experimental-test-module-mocks` is needed in `arena-node` only.

The release workflow (`.github/workflows/release.yml`) runs on a `v*` tag: it runs the installer tests, builds every asset for Linux, macOS and Windows, installs each one fresh on its own system, builds and installs the packages, and drafts the release. Every release's `SHA256SUMS` is signed by 2 of the 3 Arena release keys (`SHA256SUMS.sigs`), outside CI; key 1 is published at [testnet.bitcoinarena.io/release-key.txt](https://testnet.bitcoinarena.io/release-key.txt). `compatibility.yml` checks every night which wallets and signers work with the Arena and records the results for the site's compatibility page ([docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)).

The repository and its releases are private for now: invited users only.
