import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const directory = mkdtempSync(join(tmpdir(), 'cspprove-cli-'));
after(() => {
  rmSync(directory, { recursive: true, force: true });
});

function cspprove(...args: string[]) {
  return spawnSync(process.execPath, ['src/cli.ts', ...args], { encoding: 'utf8' });
}

function policy(text: string): string {
  const file = join(directory, `policy-${Math.random().toString(36).slice(2)}.txt`);
  writeFileSync(file, text);
  return file;
}

test('prints the version', () => {
  assert.match(cspprove('--version').stdout, /^\d+\.\d+\.\d+\n$/);
});

test('prints help with every exit code, and one example', () => {
  const result = cspprove('--help');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^usage: cspprove run/);
  assert.match(
    result.stdout,
    /exit codes: 0 holds, 1 does not hold, 2 wrong usage, 3 not proven or could not finish/,
  );
  assert.match(result.stdout, /example: cspprove run/);
});

for (const args of [[], ['--unknown'], ['run'], ['crawl'], ['run', '--site', 'http://127.0.0.1']]) {
  test(`refuses ${args.join(' ') || 'nothing'}`, () => {
    const result = cspprove(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^cspprove: /);
    assert.equal(result.stdout, '');
  });
}

test('refuses a site that is not on this machine before it does anything', () => {
  const result = cspprove(
    'run',
    '--site',
    'http://203.0.113.9',
    '--policy',
    policy("default-src 'none'"),
    '--scripts',
    directory,
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /203\.0\.113\.9 is not on this machine and not listed/);
  assert.match(result.stderr, /--allow-host 203\.0\.113\.9/);
});

test('refuses a site with a password in it, and does not repeat the password', () => {
  const result = cspprove(
    'run',
    '--site',
    'http://user:hunter2secret@127.0.0.1',
    '--policy',
    policy("default-src 'none'"),
    '--scripts',
    directory,
  );
  assert.equal(result.status, 2);
  assert.ok(!result.stderr.includes('hunter2secret'));
});

test('refuses a policy that is more than one', () => {
  const result = cspprove('check', '--policy', policy("default-src 'none', img-src 'self'"));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /more than one policy/);
});

test('refuses scripts that cannot be found', () => {
  const result = cspprove(
    'run',
    '--site',
    'http://127.0.0.1',
    '--policy',
    policy("default-src 'none'"),
    '--scripts',
    join(directory, 'nothing'),
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot be read/);
});

test('says that Playwright is missing and does not start a run', () => {
  const result = cspprove(
    'run',
    '--site',
    'http://127.0.0.1',
    '--policy',
    policy("default-src 'none'"),
    '--scripts',
    directory,
  );
  assert.equal(result.status, 3);
  assert.match(result.stderr, /@playwright\/test is not installed/);
});

test('check reads a policy as text and says that it did only that', () => {
  const result = cspprove(
    'check',
    '--policy',
    policy("script-src 'self' 'unsafe-inline'; object-src 'none'"),
  );
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^the policy is weak$/m);
  assert.match(result.stdout, /high {2}script-src {2}'unsafe-inline' allows/);
  assert.match(result.stdout, /no browser was used and no site was visited/);
});

test('check with --strict fails a weak policy and passes a plain one', () => {
  assert.equal(
    cspprove('check', '--strict', '--policy', policy("script-src 'unsafe-inline'")).status,
    1,
  );
  assert.equal(
    cspprove(
      'check',
      '--strict',
      '--policy',
      policy("default-src 'none'; script-src 'self'; object-src 'none'; base-uri 'none'"),
    ).status,
    0,
  );
});

test('check --json is one document with the findings', () => {
  const result = cspprove('check', '--json', '--policy', policy("script-src 'unsafe-inline'"));
  const value: unknown = JSON.parse(result.stdout);
  assert.ok(typeof value === 'object' && value !== null && 'findings' in value && 'solid' in value);
});

test('names with control characters are written out', () => {
  const result = cspprove(
    'check',
    '--policy',
    policy("script-src 'self' https://a.example/\u001b[31mx"),
    '--verbose',
  );
  assert.equal(result.status, 2);
  assert.ok(!result.stderr.includes('\u001b'));
});

test('stops quietly when output is closed', async () => {
  const child = spawn(process.execPath, ['src/cli.ts', '--help'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.destroy();
  let errors = '';
  child.stderr.on('data', (data) => {
    errors += data;
  });
  const [status] = await once(child, 'close');
  assert.deepEqual([status, errors], [0, '']);
});

test('reports output that cannot be written', () => {
  const result = spawnSync(process.execPath, ['src/cli.ts', '--help'], {
    stdio: ['ignore', openSync(devNull, 'r'), 'pipe'],
    encoding: 'utf8',
  });
  assert.equal(result.status, 3);
  assert.match(result.stderr, /^cspprove: /);
});

for (const option of [['--allow-host', '203.0.113.9'], ['--production']]) {
  test(`${option[0]} lets a site that is not local through the gate`, () => {
    const result = cspprove(
      'run',
      '--site',
      'http://203.0.113.9',
      ...option,
      '--policy',
      policy("default-src 'none'"),
      '--scripts',
      directory,
    );
    assert.equal(result.status, 3);
    assert.match(result.stderr, /@playwright\/test is not installed/);
  });
}

test('refuses a policy that is not a file', () => {
  for (const path of ['/dev/null', directory]) {
    const result = cspprove('check', '--policy', path);
    assert.equal(result.status, 2, path);
    assert.match(result.stderr, /is not a file/);
  }
});

test('refuses a report folder that is a file, before it runs anything', () => {
  const file = policy('x');
  const result = cspprove(
    'run',
    '--site',
    'http://127.0.0.1',
    '--policy',
    policy("default-src 'none'"),
    '--scripts',
    directory,
    '--out',
    file,
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /exists and is not a folder/);
});
