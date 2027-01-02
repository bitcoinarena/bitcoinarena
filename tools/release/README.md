# Release builds

`build-release.sh <version> <os> <arch> <out> [commit]` (the commit is HEAD when none is given) builds one node archive from one commit:
the commit's tracked files (`git archive`), pinned npm dependencies, and pinned downloads
(Node, cloudflared, Tor, and the custody binaries) checked against their SHA-256. The archive
is written as tar with a fixed owner, file order and mtime and `gzip -n` (zip on Windows).
The script itself sets `umask 022`, `TZ=UTC` and `LC_ALL=C` and, on macOS, gives every link the rights Linux has, whatever the caller has.
`sign-part.mjs` signs `SHA256SUMS` with one release key, `combine-sigs.mjs` checks that 2 of the 3 keys signed (below).

## The protocol bump gate: every hosted client reads its rounds (kanban #5113)

On 2026-12-14 the network moved to protocol 41 and Orange Pill Run v2/v3's rounds were written at 41, which the clients their manifests pin
cannot read ("protocol version 41, this build speaks 1 .. 40"); only a playtest found it. So, in this checklist,
**before a tag and before every seat roll**, on the tree that ships or rolls:

    node packages/arena-node/tools/client-reads-gate.mjs                       # this tree's apps (packages/<app>/plugin/*.js)
    ARENA_APPS=<the seat's list> node packages/arena-node/tools/client-reads-gate.mjs --plugins <seat db>.plugins   # what a seat hosts

It reads, for every hosted game version, the version its rounds would be created at - max(its manifest's floor, min(the network's newest,
the most its pinned client reads)) - and puts it to the client itself (`src/client-reads.js`, the seats' own check). Exit 1 (**no tag, no
roll**) when a game's newest version cannot read it, or when `apps.lock.json` `protocolMost` says another most than the pinned client reads.
It also fails when the newest version's client is past a script limit (`src/client-reads.js`, kanban #6147): more than 12 MiB of scripts of one
client that name the version list, or in one script more than 16 lists, a list over 4096 bytes, or more than 8 named constants in them.
CI's release test job runs it (`.github/workflows/release.yml`, "hosted clients read their rounds"). A protocol bump (a new
`SUPPORTED_PROTOCOL_VERSIONS` entry) passes only when every hosted game either reads the new version or is created below it.

## Sign a release: 2 of 3 keys (kanban #3920)

A node installs a release only when `SHA256SUMS` carries valid Ed25519 signatures from at least **2 distinct keys** of the
pinned key set (`PINNED_KEYSET` in `packages/arena-installer/src/release-verify.js`):

| Key | Public key | Held by |
|---|---|---|
| key 1 | `ce8d1ee7c371883e7c2e843f243ee6c648d3952a14f9e1eabf71e8cc5a90c892` | the owner, encrypted, on his own machine (the key of every release before #3920) |
| key 2 | `7ef3d6e6471b36e771da1e6e29432907ef22e35e422e8bf2893d55cec5c4c78e` | the code session's signer |
| key 3 | `5fca22462162d1b75cea8cee12684243eac20ddaba11466c6dc392e5b6c7fe95` | the third key holder |

Files of a signed release, beside the assets:

- `SHA256SUMS.sigs` - one line per key: `<public key hex> <signature base64>`. What a 2-of-3 node reads.
- `SHA256SUMS.sig` - key 1's signature alone, base64. What a node from before #3920 reads (it trusts only key 1).
- `KEYSET-<seq>.json` - only after a key rotation (below); `download.json` names them in `keysets`.

Steps (no key ever on a live host, kanban #3553):

1. Each holder, on his own machine, first **rebuilds the release himself** from its tag (below, "Verify a release": every os/arch
   into a fresh out dir), then signs with his own key against that rebuild:
   `node tools/release/sign-part.mjs <dir>/SHA256SUMS <key.pem> --rebuilt <his out dir>` - writes `<dir>/SHA256SUMS.sig-<first 16 hex of the key>`.
   **No signature over what CI drafted alone** (kanban #4872, prepub K-16): without `--rebuilt`, or when an archive (or any other line
   the rebuild has) differs from CI's or is missing from the rebuild, it refuses. The packaging lines (`.exe`, `.deb`, `.dmg`), which are not
   reproducible by construction, are named on the terminal as not rebuilt. With 2 keys required, every release is rebuilt by 2 holders.
   An encrypted PKCS#8 pem asks for its passphrase on the terminal (no echo, never stored); an unencrypted pem must be mode 600.
   Plain Node crypto: it works on macOS, whose openssl (LibreSSL) has no Ed25519. `--encrypt <plain pem> <out pem>` encrypts a key.
2. Bring the `.sig-*` parts (public data) into one directory with `SHA256SUMS` and run
   `node tools/release/combine-sigs.mjs <dir>` - it keeps the parts that verify with a key of the set, writes `SHA256SUMS.sigs`
   and `SHA256SUMS.sig` (key 1's), checks the result as a node does and **exits 1 below 2 keys: then nothing is published**.
   It warns when key 1's part is missing: nodes from before #3920 would refuse that release.
   `--check` checks what is there without writing.
3. `node tools/release/unlisted.mjs <version> <dir> <page dir> <folder> <out download.json>` splits the assets into pieces, copies
   `SHA256SUMS`, `SHA256SUMS.sig`, `SHA256SUMS.sigs` and any `KEYSET-*.json` beside the pieces and names them in `download.json`.
4. `node tools/release/latest.mjs <version> <commit> <dir> <out> [download.json]` writes `latest.json`. It is signed the same way:
   `sign-part.mjs <out>/latest.json <key>` per holder, then `combine-sigs.mjs <out> latest.json`
   (a node offers a release when `latest.json.sig` verifies with one key of the set - an offer only; the install needs 2).

**The transition (the first 2-of-3 release).** Every node from before #3920 verifies only `SHA256SUMS.sig` with key 1. So the
release that brings the 2-of-3 verifier MUST be signed by key 1 (its `SHA256SUMS.sig` and `latest.json.sig`), or those nodes never
update again; and it must already carry a second key in `SHA256SUMS.sigs`, so the nodes it creates accept the next release. Keep
key 1 in every release until no node older than the transition release is left. A release signed only by key 2 and key 3 is
accepted by 2-of-3 nodes and refused by older ones (combine-sigs says so).

**Rotation (changing the key set).** Write `KEYSET-<seq>.json` = `{ "arenaReleaseKeyset": 1, "seq": <current + 1>, "threshold": 2,
"keys": [ ...64-hex public keys ] }`; at least 2 holders of the CURRENT set run `sign-part.mjs --keyset KEYSET-<seq>.json <key>`;
`combine-sigs.mjs <dir> --keyset KEYSET-<seq>.json` merges the parts into its `sigs` and exits 1 unless 2 keys of the current set
signed. Publish it with the next release (`download.json` `keysets`); a node checks the chain from the newest set it knows, keeps
the new set in `<home>/release-keyset.json` and never goes back to a lower seq. The signatures cover
`arena-release-keyset/1\n` + the JSON of `{ arenaReleaseKeyset, seq, threshold, keys }`, never the bytes of a `SHA256SUMS`.
A threshold below 2 is refused. The next release's code should pin the new set too (`PINNED_KEYSET`, its seq).

`sign.sh <dir> <key.pem> [file] [--rebuilt <your out dir>]` only runs `sign-part.mjs` (one key; it has no default key path any more).

**`SHA256SUMS` is signed only against your own rebuild** (kanban #4872): `sign-part.mjs <dir>/SHA256SUMS <key> --rebuilt <your out dir>`
compares the release's lines with the `SHA256SUMS` of the holder's own rebuild ("Verify a release" below) before it opens the key,
and stops without `--rebuilt`. `latest.json` and a key-set change need no rebuild.

## Release publishers (kanban #3929, spec §27A.10)

Bitcoin Arena is one release publisher among any number. A publisher offers software; each operator decides whose software runs on
his node; the bonded nodes decide which rules apply (a protocol version by census support, a game config by the ballot) - never a
publisher, and never a height, date or flag compiled into a release.

**A publisher is a key set:** 2..16 distinct Ed25519 keys and a threshold >= 2. Its id is
`SHA-256("arena-release-publisher/1" || JSON.stringify({ seq: 0, threshold, keys: <sorted lower-case hex> }))` - the hash of its
first set. A rotation (`KEYSET-<seq>.json`, signed by the threshold of the current set, as in the section above) keeps the id. Bitcoin
Arena's id is `519ec93e10cef54a8a53a7a8a982820eeb3d4932e470cef4d3d977bbc94c228b` (the pinned 2-of-3 set).

**Become a publisher:**

1. Build reproducibly: `tools/release/build-release.sh <version> <os> <arch> out` from a tagged commit, so anyone can rebuild your
   assets and compare their SHA-256 with your `SHA256SUMS`.
2. Make your keys, one per holder, each on his own machine (`node tools/release/sign-part.mjs --encrypt <plain pem> <out pem>`
   keeps a key behind a passphrase). Only the public keys leave the machines.
3. Publish your string and id where your users can compare them:

       node tools/release/publisher.mjs --name "<name>" --threshold 2 --key <hex> --key <hex> [--key <hex>] --source https://<you>/latest.json
       node tools/release/publisher.mjs --show <arena-publisher:...>     what a string names

4. Sign each release: every key holder runs `node tools/release/sign-part.mjs <dir>/SHA256SUMS <their pem> --rebuilt <their own rebuild's out dir>`; you combine and check as a node
   does, against your own set (no key 1 and no `SHA256SUMS.sig` for old updaters - those belong to Bitcoin Arena's transition):

       node tools/release/combine-sigs.mjs <dir> --publisher <arena-publisher:...>

   It exits 1 below your threshold. Sign `latest.json` the same way (one key is enough for an offer; the install needs the threshold).
5. Serve `latest.json` (+ `latest.json.sig`) at the source you named, with `download` pointing at your assets, `SHA256SUMS`,
   `SHA256SUMS.sigs` and any `KEYSET-<seq>.json`. Where a release comes from does not matter: the signatures decide.

**An operator adds or removes a publisher** on the owner page (Updates, Release publishers): paste its string - the page shows the id it
hashes to before it is added - then Follow it to take its updates automatically. Remove takes effect at once and leaves the running
software alone. The list is `<home>/release-publishers.json` (`arena-release-publishers/1`; another path with `release_publishers=` in
`arena.conf`):

    { "format": "arena-release-publishers/1", "follow": "<id or null>", "auto_update": true,
      "publishers": [ { "id": "<64 hex>", "name": "<label>", "genesis": { "threshold": 2, "keys": [...] },
                        "keyset": { "seq": 0, "threshold": 2, "keys": [...] }, "sources": ["https://.../latest.json"], "added_ms": 0 } ] }

A release is installed only when the threshold of keys of ONE listed publisher's current set signed its `SHA256SUMS` (signatures of
different publishers never add up). By itself the node installs only the followed publisher's releases, only newer ones, never a
downgrade (`auto_update` false or `follow` null: never). `arena-install --update <asset>` takes a release of any listed publisher. The
first install asks (neither answer preselected; headless `--trust-publisher <string or id>` / `--no-publisher`); a node installed before
the list keeps updating from Bitcoin Arena's set as before and is asked once on its owner page. `GET /release/running` answers
`{ node, version, commit, publisher, sums, bundle }`. `advertise_up_to=<version>` in `arena.conf` holds back the protocol versions the node lists.

## The frontend bundle: PAGE-SHA256SUMS and PAGE-POINTER (kanban #3996, spec §24C.2, §24C.4, §24C.5)

Every release carries its page as one directory - the login and lobby page with everything it loads - and a signed list of it. One
command builds it from the release's source tag, before the archives:

    node tools/release/page-bundle.mjs <out> --version <version> --ref v<version> \
         --publisher <publisher id> --seq <n> [--place https://<main place>/ --place https://<another place>/]

`build-release.sh` refuses an out dir without it (kanban #5039; `ARENA_RELEASE_NO_PAGE=1` builds an archive without a page, for tests
only), and writes `SHA256SUMS` sorted by file name, so its bytes do not depend on who built in which order. `latest.mjs` takes the
network and the repository from `ARENA_RELEASE_NETWORK` / `ARENA_RELEASE_REPO`, `unlisted.mjs` the site from `ARENA_RELEASE_SITE`
(kanban #5048; testnet4, bitcoinarena/bitcoinarena and https://testnet.bitcoinarena.io by default). `custody-build.sh` needs `FORK_HASH`
(no default) and records `BUILT-FROM.custody`; its binaries are uploaded under digest names, never with `--clobber` (kanban #5040, #5046).

Without `--place` the pointer names the main place, `https://arena-verify.github.io/` (the GitHub organisation arena-verify, which holds
this one page and nothing else - kanban #3996 ruling 12080 Q5, name fixed in card comment 12085).

It takes the commit's tracked files (`git archive`), the apps at the commits `apps.lock.json` pins (each file checked against
`apps.files.json`), the WebGL client as `src/arena-ui/apps/nextblock.webgl-pin.json` pins it (downloaded from the app's release, each file
checked), refuses a page whose `arena-client.js`, `blwp-core.js` or `arena-curve.js` is not the build of the commit's source (the curve is
checked when `packages/arena-client` has its `npm ci`), and assembles the page with `tools/build-arena-page.mjs` (UI number = version).

**Game code lies only under `legacy/`** (ruling 12080 Q1, #3978's 12083 (1)): game clients are the hoster's (§25B), not the frontend's. The
one named, temporary exception is the in-page code of the frozen legacy game ids (#3967) that rounds below protocol 40 still play in the
page - Next Block's WebGL client, the apps' page parts and the game cores - placed under `legacy/` and checked by hash when loaded (the
client against its pins, a core against its sha256, each `<script>`/`<link>` of it by an `integrity` attribute the build writes). No client
of a protocol-40 game is ever in the bundle; a page with game code outside `legacy/`, or loading anything from another origin (the
analytics script is out, Q3), is refused. The first release after 40 is the only version written drops `legacy/` and its policy.

**Two policies** (Q2 as amended by 12083 (1), Q4): `csp` - strict, for the entry documents (the verify page above all): no
`'unsafe-eval'`, no `blob:` script or worker, no `'unsafe-hashes'`, inline `<script>`/`<style>` blocks by hash only, so a strict document
has no handler or style attribute (the build refuses one by name). `csp-legacy` - for the documents under `legacy/` and the app document
(`index.html`) for as long as `legacy/` exists: `'unsafe-eval'` (a checked core through `new Function`), `blob:` (the WebGL loader), handlers
and style attributes by hash with `'unsafe-hashes'`. Every HTML document carries its policy as a `<meta http-equiv="Content-Security-Policy">`,
the first element of its `<head>` - inside the hashed bytes, so a place that sends no headers (GitHub Pages, IPFS, a local file) serves the
same protection. A node's `/app/<bundle id>/<path>` sends the same policy as a header with `frame-ancestors 'none'` added. A meta policy
cannot forbid framing, so the verify page (#3998/#3999) must show no secret field unless it is the top document.

Then:

- `<out>/app/` - the bundle: the files `PAGE-SHA256SUMS` lists and nothing else - the directory the pointer's cid names. `build-release.sh`
  puts it into every archive as `app/`, with `PAGE-SHA256SUMS` and `PAGE-POINTER` put in it for the node; the node serves it at
  `/app/<bundle id>/` (`app_dir=` in `arena.conf` names another).
- `<out>/PAGE-SHA256SUMS` - `arena-page-hashes/1`, `csp <policy>`, `csp-legacy <policy>` (only when files are under `legacy/`), `entry <path>` (the entry document, when one is named), then
  `<sha256>  <size>  <path>` per file, sorted by path. The **bundle id** is its SHA-256.
- `<out>/PAGE-POINTER` - `arena-page-pointer/1`, `publisher <id>`, `version <version>`, `seq <n, one higher every release>`,
  `place <https address>` (one or more, the first is the main place), `cid <the directory's CIDv1>`, `bundle <bundle id>`. The cid is what
  `ipfs add -r --cid-version=1 <out>/app` gives (`tools/release/unixfs-cid.mjs`, held to kubo by a test).
- `<out>/SHA256SUMS` - their two lines set. So the publisher's 2-of-3 signatures of `SHA256SUMS` cover the list and the pointer: no new
  signature, no new key. Sign after the archives are built, as above.

The four release files - `SHA256SUMS`, `SHA256SUMS.sigs`, `PAGE-SHA256SUMS`, `PAGE-POINTER` - are served beside the directory under
`release/` at a place that can (the main place does, #4000) and by every node; they authenticate by signature, not by the cid.

The same tag gives the same `PAGE-SHA256SUMS` on any machine (no time, host, user or path in a file); a release whose bundle does not
rebuild to its list is not a release. No operator bytes are in a listed file: what differs per node is its unlisted `/app-config.json`
(`operator_name=`, `checker_url=` - default the main place's `verify.html#check` - and `frontend_pk=` in `arena.conf`).

What a node answers for the release it runs: `GET /release/running` (`{ node, version, commit, publisher, sums, bundle }`), `GET /release/sums` and
`/release/sums.sigs` (kept by the update that checked them), `GET /release/page-hashes`, `GET /release/pointer?publisher=<id>` (only a
pointer of that publisher, naming the bundle the node holds, that is a line of the sums it serves), `GET /app/<bundle id>/<path>` and
`GET /app-config.json` - with `frontend_pk`, the 33-byte key (66 hex) an entry made through that node names as the bringing site's payout
key (§0A.8): `frontend_pk=` in `arena.conf`, else the key the node's own fee share is paid to; `none` names no frontend. The check by anyone:
verify `sums.sigs` against a publisher key set you trust, find the hashes of `PAGE-SHA256SUMS` and `PAGE-POINTER` in the sums, fetch every
listed path and compare size, SHA-256 and the policy.

## Verify a release

1. Check out the release's commit (the tag `v<version>` points at it).
2. When the release's `SHA256SUMS` lists `PAGE-SHA256SUMS`, build the frontend bundle into the fresh out dir first
   (`page-bundle.mjs` as above, with the release's publisher id and seq): `build-release.sh` puts `app/` into an archive only when
   `<out>/PAGE-SHA256SUMS` and `<out>/app` are there, and says so when they are not. The release workflow does not run
   `page-bundle.mjs`, so an archive built by CI alone carries no bundle.
3. For each of `linux x64`, `linux arm64`, `darwin arm64`, `darwin x64`, `windows x64`, run
   `ARENA_RELEASE_PREFIX=bitcoin-arena-node tools/release/build-release.sh <version> <os> <arch> <fresh out dir> <commit>`
   with an empty `ARENA_RELEASE_CACHE`.
4. Compare each line of the new `<out>/SHA256SUMS` with the release's `SHA256SUMS`.

A pinned download whose first host no longer serves it is fetched from its archive URL
(`archive.torproject.org` for Tor, `nodejs.org/download/release` for Node), and is checked
against the same pinned checksum (kanban #1345).

## What has been measured

**2026.1.9.26** (commit `650581bd6e99`, kanban #1345, 2026-11-08). The published archives
were built on the older build machine. They were built again on the main build machine from the same commit,
with the same script and an empty download cache. All five archives are byte-identical:

| Archive | SHA-256 (both builds) |
|---|---|
| bitcoin-arena-node-2026.1.9.26-linux-x64.tar.gz | `c2155a318962a099…` |
| bitcoin-arena-node-2026.1.9.26-linux-arm64.tar.gz | `ac94b67cfc0b2f5b…` |
| bitcoin-arena-node-2026.1.9.26-darwin-arm64.tar.gz | `aea53747b0134ff3…` |
| bitcoin-arena-node-2026.1.9.26-darwin-x64.tar.gz | `278e70d766fa6706…` |
| bitcoin-arena-node-2026.1.9.26-windows-x64.zip | `fce02af9a437fcfd…` |

This proves that **assembling** an archive from its commit and its pinned inputs is
reproducible on two machines.

## What has not been proven

**The Rust binaries were not rebuilt on a second machine.** fedimintd, gatewayd,
fedimint-cli, fedimint-dbtool and arena-stake-lock enter the archives as prebuilt binaries, pinned by SHA-256 and
fetched from the `custody-6aae042d` release on the 2.0 line (`custody-5fa01c5d` on 1.9; `tools/release/custody-check.sh` holds each to the liquidation patch, kanban #3910). They were built once, on the main build machine
(`custody-build.sh`). The only other build machine is kept free of extra jobs, so no second build was made, and the SHA-256 of those binaries has
**not** been compared with an independent build. The same holds for the lock-client wasm
tracked in the repository. Until such a comparison exists, a release is reproducible only
from those pinned binaries, not from their Rust source.

Not reproducible by construction, and not claimed: the DMGs, the Windows installer and the
Debian packages (packaging steps after the archives), the web page, and the Unity WebGL client.

No public page may say more than this file does.

## The other files here

| File | What |
|---|---|
| `build-linux.sh` | a wrapper around `build-release.sh` for the Linux assets |
| `package.sh`, `package-mac.sh`, `pkg/` | the installer packages: the Windows setup `.exe`, the `.deb` and the macOS `.dmg` |
| `unlisted.mjs`, `latest.mjs` | publishing: the pieces with `download.json`, and `latest.json` (steps 3 and 4 above); `deploy/release-channel/` serves them |
| `app-frame-chrome.mjs`, `verify-page-chrome.mjs`, `verify-login-chrome.mjs`, `verify-census-chrome.mjs` | checks of the built pages in a real Chromium (Playwright) |
| `notes-intro.md`, `notes-game-versions-4044.md`, `notes-known-limits-below-40.md` | parts of the release notes |
| `state-machine-audit.md` | the state machine audit, a gate before every release |
