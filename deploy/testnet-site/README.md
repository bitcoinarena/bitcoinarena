# The site's Worker

`worker.js` is what serves testnet.bitcoinarena.io (and sends the old domain there). A change to the live Worker is made here first;
`deploy/release-channel/` answers `/release/` and `/owner` in front of it and is deployed on its own.

## Once: the setting

The guardian sockets `/guardian-1..7/guardian` and `/fed2-8` go to the host in `GUARDIAN_ORIGIN` (`https://<host>`). Without it they
answer 503. Set it as a secret, before the first deploy from this folder:

    wrangler secret put GUARDIAN_ORIGIN

A secret stays across deploys. A plain variable set in the dashboard is removed by the next deploy, and one written into `wrangler.toml`
would put the host into this repository.

## Every deploy

1. Compare before, and note the id of the version that runs now:

       node tools/release/worker-check.mjs https://testnet.bitcoinarena.io
       wrangler deployments list

2. `wrangler deploy` in this folder.
3. Compare after, with the same command as in step 1. Every line must say `ok` (exit 0).

A second address (a deployed or a local copy) is asked beside the first one and held to the same list, `paths.json`. A path added to the
Worker gets a line there.

## The way back

    wrangler rollback <version id noted in step 1>

Then compare once more.
