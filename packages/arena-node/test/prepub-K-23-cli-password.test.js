// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-21..K-27 (kanban #4877), "secrets on command lines": the seat ran fedimint-cli with `--password <the guardian's admin password>`
// for the founding setup (founding-seat.js cliSetup) and the retire audit (federation-retire.js auditGuardian) - on the command line, so
// every user of the machine reads it in `ps` while it runs. fedimint-cli takes the same option from FM_PASSWORD_API; execCli now moves a
// global --password there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execCli, cliSetup } from '../src/founding-seat.js';

const capture = () => {
  const calls = [];
  const cb = (bin, args, opts, done) => { calls.push({ bin, args, opts }); done(null, '"code"\n', ''); };
  return { calls, cb };
};

test('K-23 execCli: a global --password goes to FM_PASSWORD_API, never into the arguments', async () => {
  const { calls, cb } = capture();
  await execCli(cb, 'fedimint-cli', ['--data-dir', '/x', '--our-id', '0', '--password', 's3cret-pw', 'admin', 'audit']);
  assert.deepEqual(calls[0].args, ['--data-dir', '/x', '--our-id', '0', 'admin', 'audit']);
  assert.equal(calls[0].opts.env.FM_PASSWORD_API, 's3cret-pw');
  assert.equal(calls[0].opts.env.PATH, process.env.PATH, 'the rest of the environment is kept');
});

test('K-23 the founding setup through cliSetup puts no password on the command line', async () => {
  const { calls, cb } = capture();
  const s = cliSetup({ run: (a) => execCli(cb, 'fedimint-cli', a), apiPort: 1, password: 'guardian-pw-9', guardianName: 'n0' });
  await s.localParams({ leader: false });
  assert.ok(!calls[0].args.join(' ').includes('guardian-pw-9'), calls[0].args.join(' '));
  assert.equal(calls[0].opts.env.FM_PASSWORD_API, 'guardian-pw-9');
});

test('K-23 a subcommand\'s own --password (dev api) is left where it is: that option has no environment form', async () => {
  const { calls, cb } = capture();
  await execCli(cb, 'fedimint-cli', ['--data-dir', '/x', 'dev', 'api', 'm', 'null', '--peer-id', '0', '--password', 'p']);
  assert.deepEqual(calls[0].args.slice(-2), ['--password', 'p']);
});

test('K-23 a failure still hides a password in its message', async () => {
  const cb = (bin, args, opts, done) => done(Object.assign(new Error(`Command failed: ${bin} ${args.join(' ')} --password leaked`), { cmd: 'x --password leaked' }), '', '');
  await assert.rejects(execCli(cb, 'fedimint-cli', ['--password', 'pw', 'admin', 'audit']), (e) => !/leaked/.test(e.message) && !/leaked/.test(e.cmd));
});
