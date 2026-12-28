import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exitCode } from '../src/report.ts';
import { judge } from '../src/verdict.ts';
import { loaded, refused, run, script } from './runs.ts';

const clean = { visited: [], unvisited: [], listed: false };

test('scripts that pass both ways hold, and the judgement says for how many', () => {
  const same = [script('a.spec.ts:3', 'passed', 100), script('b.spec.ts:3', 'passed', 5000)];
  const result = judge([run('chromium', same)], [run('chromium', same)]);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.refusals, []);
  assert.equal(result.holdsFor.scripts, 2);
  assert.equal(exitCode(result, clean), 0);
});

test('a script that passes without the policy and fails with it is a failure, with what was refused', () => {
  const before = [script('pay.spec.ts:18', 'passed', 100)];
  const after = [script('pay.spec.ts:18', 'failed', 100, 'Error: expected 1')];
  const events = [refused(300, '/checkout', 'http://pay.example/pay.js', 'script-src-elem')];
  const result = judge([run('firefox', before)], [run('firefox', after, events)]);
  assert.deepEqual(result.failures, [
    {
      script: 'pay.spec.ts:18',
      engines: ['firefox'],
      reason: 'script-src-elem refused http://pay.example/pay.js',
    },
  ]);
  assert.equal(exitCode(result, clean), 1);
});

test('a refused picture that fails no script is still listed and fails the run', () => {
  const same = [script('silent.spec.ts:3', 'passed', 100)];
  const result = judge(
    [run('chromium', same)],
    [run('chromium', same, [refused(300, '/silent', 'http://rare.example/decor.png')])],
  );
  assert.equal(result.failures.length, 0);
  assert.deepEqual(result.refusals, [
    {
      directive: 'img-src',
      blocked: 'http://rare.example/decor.png',
      page: '/silent',
      engines: ['chromium'],
      scripts: ['silent.spec.ts:3'],
    },
  ]);
  assert.equal(exitCode(result, clean), 1);
});

test('what the site refused without the policy does not hide what the policy refuses', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const result = judge(
    [run('chromium', same, [refused(300, '/', 'http://x.example/a.png', 'img-src', false)])],
    [run('chromium', same, [refused(300, '/', 'http://x.example/a.png')])],
  );
  assert.equal(result.refusals.length, 1);
});

test('a script that fails without the policy is not proven, and not blamed on the policy', () => {
  const result = judge(
    [run('chromium', [script('a.spec.ts:3', 'failed', 100)])],
    [run('chromium', [script('a.spec.ts:3', 'failed', 100)])],
  );
  assert.deepEqual(result.failures, []);
  assert.match(result.notProven.join(), /a\.spec\.ts:3 in chromium: failed without the policy/);
  assert.equal(exitCode(result, clean), 3);
});

test('a skipped script is not proven', () => {
  const result = judge(
    [run('chromium', [script('a.spec.ts:3', 'passed', 100)])],
    [run('chromium', [script('a.spec.ts:3', 'skipped', 100)])],
  );
  assert.match(result.notProven.join(), /skipped under the policy/);
  assert.equal(exitCode(result, clean), 3);
});

test('a browser that did not start is named, and the others still count', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const result = judge(
    [run('chromium', same), run('webkit', [], [], { problem: 'webkit is not installed' })],
    [run('chromium', same), run('webkit', [], [], { problem: 'webkit is not installed' })],
  );
  assert.match(result.notProven.join(), /webkit did not run: webkit is not installed/);
  assert.equal(result.holdsFor.scripts, 1);
  assert.equal(exitCode(result, clean), 3);
});

test('a browser where the canary was not refused proves nothing', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const result = judge([run('chromium', same)], [run('chromium', same, [], { canary: 'failed' })]);
  assert.match(result.notProven.join(), /did not enforce the canary/);
  assert.equal(result.holdsFor.scripts, 0);
  assert.equal(exitCode(result, clean), 3);
});

test('no browser started by the scripts means no policy was applied', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const bare = { ...run('chromium', same), events: [] };
  const result = judge([run('chromium', same)], [bare]);
  assert.match(result.notProven.join(), /no policy was applied/);
  assert.equal(exitCode(result, clean), 3);
});

test('pages of a list that no script visits make the run unproven', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const result = judge([run('chromium', same)], [run('chromium', same)]);
  const coverage = {
    visited: [{ path: '/', engines: ['chromium'] }],
    unvisited: [{ path: '/rare', engines: ['chromium'] }],
    listed: true,
  };
  assert.equal(exitCode(result, coverage), 3);
});

test('a script that asks for bypassCSP is named, and the policy still was applied', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const after = run('chromium', same, [
    { t: 'context', time: 3, engine: 'chromium', overrides: ['bypassCSP'] },
  ]);
  const result = judge([run('chromium', same)], [after]);
  assert.match(result.notes.join(), /bypassCSP: it was switched off/);
});

test('a script that uses a browser started elsewhere is not proven', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const after = run('chromium', same, [{ t: 'unhooked', time: 3, how: 'connectOverCDP' }]);
  assert.match(judge([run('chromium', same)], [after]).notProven.join(), /connectOverCDP/);
});

test('the nonce that is the same in two loads is found', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const load = (time: number, nonce: string) => loaded(time, '/n', { nonces: [nonce] });
  assert.deepEqual(
    judge([run('chromium', same)], [run('chromium', same, [load(3, 'a'), load(4, 'a')])])
      .staticNonce,
    ['/n'],
  );
  assert.deepEqual(
    judge([run('chromium', same)], [run('chromium', same, [load(3, 'a'), load(4, 'b')])])
      .staticNonce,
    [],
  );
});

test('the policy of the site that was removed, and a meta policy, are named', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const events = [loaded(3, '/own', { siteCsp: true }), loaded(4, '/meta', { metaCsp: true })];
  const result = judge([run('chromium', same)], [run('chromium', same, events)]);
  assert.deepEqual([result.siteCsp, result.metaCsp], [['/own'], ['/meta']]);
});

test('no page loaded at all is not proven', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const empty = {
    ...run('chromium', same),
    events: [{ t: 'context' as const, time: 1, engine: 'chromium', overrides: [] }],
  };
  const result = judge([run('chromium', same)], [empty]);
  assert.match(result.notProven.join(), /no page of the site was loaded/);
});

test('a flood of refusals that was cut is said, and is not proven', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const events = [{ t: 'overflow' as const, time: 3, what: 'violations' as const }];
  const result = judge([run('chromium', same)], [run('chromium', same, events)]);
  assert.match(result.notProven.join(), /more different refusals than are kept in one process/);
});

test('a page that was not answered by the hook is not proven, with the page and the reason', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const events = [
    {
      t: 'unapplied' as const,
      time: 3,
      path: '/landed',
      frame: 'main' as const,
      reason: 'reached through a redirect',
    },
  ];
  const result = judge([run('chromium', same)], [run('chromium', same, events)]);
  assert.match(
    result.notProven.join(),
    /chromium: \/landed was reached through a redirect, so it carries no policy/,
  );
  assert.equal(exitCode(result, clean), 3);
});

test('something the hook could not see is not proven', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const events = [{ t: 'unseen' as const, time: 3, what: 'a worker was started' }];
  const result = judge([run('chromium', same)], [run('chromium', same, events)]);
  assert.match(result.notProven.join(), /chromium: a worker was started/);
});

test('a page with a meta policy is not proven, because its refusals cannot be told apart', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const result = judge(
    [run('chromium', same)],
    [run('chromium', same, [loaded(3, '/meta', { metaCsp: true })])],
  );
  assert.match(result.notProven.join(), /\/meta carries a policy in a meta element/);
});

test('two scripts with one name are not proven', () => {
  const twin = { ...script('a.spec.ts:3', 'passed', 100), duplicate: true };
  const result = judge([run('chromium', [twin])], [run('chromium', [twin])]);
  assert.match(result.notProven.join(), /a\.spec\.ts:3 .* more than once/);
  assert.equal(result.holdsFor.scripts, 0);
});

test('framed pages are named, for frame-ancestors', () => {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const frame = { ...loaded(3, '/in'), frame: 'frame' as const };
  assert.deepEqual(judge([run('chromium', same)], [run('chromium', same, [frame])]).framed, [
    '/in',
  ]);
});
