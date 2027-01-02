# The site's Worker

`worker.js` is what serves testnet.bitcoinarena.io (and sends the old domain there). A change to the live Worker is made here first;
`deploy/release-channel/` answers `/release/` and `/owner` in front of it and is deployed on its own.

## Once: the setting

The guardian sockets `/guardian-1..7/guardian` and `/fed2-8` go to the host in `GUARDIAN_ORIGIN` (`https://<host>`). Without it they
answer 503. It is a secret of the Worker and goes in with the first version that needs it, from a file outside the repository:

    {"GUARDIAN_ORIGIN": "https://<host>"}

A secret stays across deploys. A plain variable set in the dashboard is removed by the next deploy, and one written into `wrangler.toml`
would put the host into this repository. Not `wrangler secret put`: it is refused while the newest upload is not the live version (after
a rollback, for example), and a deploy right behind it then goes out without the setting.

## Every deploy

1. Compare before, and note the id of the version that runs now:

       node tools/release/worker-check.mjs https://testnet.bitcoinarena.io
       wrangler deployments list

2. Upload without making it live, and look that the setting is in it:

       wrangler versions upload            (with `--secrets-file <file>` when the setting is new or changes)
       wrangler versions view <new id>

3. Make it live, compare with the same command as in step 1, and go back at once when a line does not say `ok`:

       wrangler versions deploy <new id>@100% -y
       wrangler rollback <id from step 1> -y

A second address (a deployed or a local copy) is asked beside the first one and held to the same list, `paths.json`. A path added to the
Worker gets a line there.

## The way back

    wrangler rollback <version id noted in step 1>

Then compare once more.
