import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fixtures, type Harness, harness, type Stop } from './harness.ts';

const slow = { timeout: 1_800_000 };
const scripts = join(fixtures, 'e2e');
const config = join(fixtures, 'playwright.config.ts');
const good =
  "default-src 'none'; script-src 'self' 'unsafe-inline' CDN PAY RARE; style-src 'self' 'unsafe-inline' CDN; img-src 'self' data: CDN RARE; font-src CDN";
let lab: Harness;

before(async () => {
  lab = await harness();
});

after(async () => {
  await lab.stop();
});

function run(args: string[], policy: string, stop?: Stop) {
  return lab.cspprove(
    args.includes('--config') ? args : [...args, '--config', config],
    policy,
    stop,
  );
}

function document(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  assert.ok(typeof value === 'object' && value !== null);
  return Object.fromEntries(Object.entries(value));
}

test('a policy that lets every script pass, a page that no script visits', slow, async () => {
  const result = await run(
    ['run', '--site', 'SITE', '--scripts', scripts, '--browsers', 'chromium', '--json'],
    good,
  );
  const report = document(result.stdout);
  assert.equal(report['outcome'], 'holds');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(report['engines'], [
    { engine: 'chromium', without: { passed: 7, total: 7 }, with: { passed: 7, total: 7 } },
  ]);
  assert.deepEqual(report['holdsFor'], { scripts: 7, pages: 7 });
});

test(
  'a page in the list that no script visits is named and the verdict is not proven',
  slow,
  async () => {
    const list = join(lab.directory, 'pages.txt');
    writeFileSync(list, `# pages\n/\n/shop\n/never-visited\n${lab.site.site}/checkout?x=1\n`);
    const result = await run(
      [
        'run',
        '--site',
        'SITE',
        '--scripts',
        join(scripts, 'home.spec.ts'),
        '--browsers',
        'chromium',
        '--pages',
        list,
      ],
      good,
    );
    assert.equal(result.status, 3, result.stdout);
    assert.match(result.stdout, /3 pages in your list that no script visits/);
    assert.match(result.stdout, /not proven: it holds for 1 script and 1 page/);
    assert.doesNotMatch(result.stdout, /^holds for/m);
    const coverage = readFileSync(join(result.out, 'coverage.txt'), 'utf8');
    assert.match(coverage, /\/never-visited {2}not in chromium/);
    assert.match(coverage, /\/ {2}chromium/);
  },
);

test(
  'a source the policy lacks fails the script, and a refused picture that fails nothing is listed',
  slow,
  async () => {
    const bad =
      "default-src 'none'; script-src 'self' 'unsafe-inline' CDN RARE; style-src 'self' 'unsafe-inline' CDN; img-src 'self' data: CDN; font-src CDN";
    const result = await run(
      ['run', '--site', 'SITE', '--scripts', scripts, '--browsers', 'chromium'],
      bad,
    );
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /with policy 6 of 7 pass/);
    assert.match(
      result.stdout,
      /checkout\.spec\.ts:3 {2}chromium {2}script-src-elem refused http:\/\/localhost:\d+\/pay\.js/,
    );
    assert.match(
      result.stdout,
      /img-src http:\/\/localhost:\d+\/decor\.png {2}on \/silent {2}chromium {2}seen by silent\.spec\.ts:3/,
    );
    assert.match(result.stdout, /^does not hold: 1 script fail and 2 things refused$/m);
    assert.doesNotMatch(result.stdout, /^holds for/m);
  },
);

test('a script that asks to bypass the policy is not believed', slow, async () => {
  const lacking = good.replace(' PAY', '');
  const result = await run(
    ['run', '--site', 'SITE', '--scripts', join(fixtures, 'bypass'), '--browsers', 'chromium'],
    lacking,
  );
  assert.equal(result.status, 1, result.stdout);
  assert.match(
    result.stdout,
    /bypass\.spec\.ts asks for bypassCSP: it is switched off during the run/,
  );
  assert.match(
    result.stdout,
    /bypass\.spec\.ts:5 {2}chromium {2}script-src-elem refused http:\/\/localhost:\d+\/pay\.js/,
  );
});

test('cookies and tokens of the site never reach the output or the files', slow, async () => {
  const lacking = good.replace(' RARE;', ';').replace('data: CDN RARE', 'data: CDN');
  const result = await run(
    [
      'run',
      '--site',
      'SITE',
      '--scripts',
      join(fixtures, 'secrets'),
      '--browsers',
      'chromium',
      '--verbose',
    ],
    lacking,
  );
  assert.equal(result.status, 1, result.stdout);
  const everything = lab.everything(result);
  for (const secret of ['SECRETCOOKIE123', 'SECRETTOKEN456']) {
    assert.ok(!everything.includes(secret), `${secret} was found`);
  }
  assert.match(result.stdout, /secrets\/cookie\.spec\.ts|cookie\.spec\.ts:3/);
  assert.match(
    result.stdout,
    /cookie\.spec\.ts:3 {2}chromium {2}img-src refused http:\/\/localhost:\d+\/decor\.png/,
  );
});

test(
  'the policy of the site is taken out, a meta policy is named, a static nonce is found',
  slow,
  async () => {
    const nonce = "default-src 'none'; script-src 'nonce-fixed'; img-src 'self'";
    const result = await run(
      ['run', '--site', 'SITE', '--scripts', join(fixtures, 'pages'), '--browsers', 'chromium'],
      nonce,
    );
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /the policy of the site was taken out first on 1 page: \/own-csp/);
    assert.match(
      result.stdout,
      /a meta element carries a policy as well, and it stays: \/meta-csp/,
    );
    assert.match(result.stdout, /the nonce is the same in two loads of \/nonce-static/);
    assert.doesNotMatch(result.stdout, /refused by another policy/);
    assert.match(
      result.stdout,
      /high {2}script-src {2}a nonce written in the policy is the same in every answer/,
    );
  },
);

test('scripts that open no browser prove nothing', slow, async () => {
  const result = await run(
    ['run', '--site', 'SITE', '--scripts', join(fixtures, 'empty'), '--browsers', 'chromium'],
    good,
  );
  assert.equal(result.status, 3, result.stdout);
  assert.match(result.stdout, /no page of the site was loaded/);
  assert.match(result.stdout, /pages the scripts visited: 0/);
  assert.doesNotMatch(result.stdout, /^holds for/m);
});

test('a run that takes too long is stopped, and nothing of it is left', slow, async () => {
  const result = await run(
    ['run', '--site', 'SITE', '--scripts', scripts, '--browsers', 'chromium', '--timeout', '1'],
    good,
  );
  assert.equal(result.status, 3, result.stdout);
  assert.match(result.stdout, /ran longer than 1 seconds and was stopped/);
  assert.equal(await stillRunning(), '');
});

const every = process.env['CI'] === undefined ? ['chromium'] : ['chromium', 'firefox', 'webkit'];

test('the browsers one after the other, all three on a worker', slow, async () => {
  const result = await run(
    [
      'run',
      '--site',
      'SITE',
      '--scripts',
      join(scripts, 'shop.spec.ts'),
      '--browsers',
      every.join(','),
    ],
    good,
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(
    result.stdout,
    new RegExp(`^holds for 1 script and 1 page in ${every.join(', ')}$`, 'mu'),
  );
  const engines = document(readFileSync(join(result.out, 'report.json'), 'utf8'))['engines'];
  assert.ok(Array.isArray(engines));
  assert.deepEqual(
    engines.map((row) =>
      typeof row === 'object' && row !== null ? Reflect.get(row, 'engine') : undefined,
    ),
    every,
  );
});

test(
  'shrink takes out what no script needs, and what is left is proven by a run',
  slow,
  async () => {
    const only = join(fixtures, 'shrink.config.ts');
    const args = [
      'shrink',
      '--site',
      'SITE',
      '--scripts',
      scripts,
      '--config',
      only,
      '--browsers',
      'chromium',
      '--repeat',
      '2',
      '--verbose',
    ];
    const result = await run(args, good);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /are never needed: .*script-src 'unsafe-inline'/);
    assert.match(
      result.stdout,
      /a source was only left out after 2 runs that passed in every browser/,
    );
    assert.match(result.stderr, /run 2 of 2/);
    const smallest = readFileSync(join(result.out, 'policy.min.txt'), 'utf8').trim();
    assert.ok(!/script-src[^;]*unsafe-inline/u.test(smallest), smallest);
    assert.ok(statSync(join(result.out, 'policy.min.txt')).mode % 0o1000 === 0o600);
    const again = await run(
      ['run', '--site', 'SITE', '--scripts', scripts, '--config', only, '--browsers', 'chromium'],
      smallest,
    );
    assert.equal(again.status, 0, again.stdout);
    const without = smallest.replace(` ${lab.site.pay}`, '');
    assert.notEqual(without, smallest, 'the policy had no source for the payment script');
    const missing = await run(
      ['run', '--site', 'SITE', '--scripts', scripts, '--config', only, '--browsers', 'chromium'],
      without,
    );
    assert.equal(missing.status, 1, missing.stdout);
  },
);

test(
  'a page that raises thousands of refusals does not flood the output or the memory',
  slow,
  async () => {
    const result = await run(
      ['run', '--site', 'SITE', '--scripts', join(fixtures, 'flood'), '--browsers', 'chromium'],
      "default-src 'none'; script-src 'unsafe-inline'",
    );
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /and \d+ more, all of them in report\.json/);
    assert.match(result.stdout, /more different refusals than are kept in one process/);
    assert.ok(result.stdout.split('\n').length < 150, `${result.stdout.split('\n').length} lines`);
  },
);

test(
  'a script that answers a page of the site by itself is named, one that only mocks a picture is not',
  slow,
  async () => {
    const answers = await run(
      [
        'run',
        '--site',
        'SITE',
        '--scripts',
        join(fixtures, 'routes', 'answers.spec.ts'),
        '--browsers',
        'chromium',
      ],
      good,
    );
    assert.equal(answers.status, 3, answers.stdout);
    assert.match(
      answers.stdout,
      /a script answered a page of the site by itself with a route, and that page carries no policy/,
    );
    const mocks = await run(
      [
        'run',
        '--site',
        'SITE',
        '--scripts',
        join(fixtures, 'routes', 'mocks.spec.ts'),
        '--browsers',
        'chromium',
      ],
      good,
    );
    assert.equal(mocks.status, 0, mocks.stdout);
    assert.doesNotMatch(mocks.stdout, /by itself with a route/);
  },
);

test('a source that a page needs one load in three is not left out', slow, async () => {
  const result = await run(
    [
      'shrink',
      '--site',
      'SITE',
      '--scripts',
      join(fixtures, 'sometimes'),
      '--browsers',
      'chromium',
      '--repeat',
      '3',
    ],
    "default-src 'none'; script-src 'self' PAY RARE",
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const smallest = readFileSync(join(result.out, 'policy.min.txt'), 'utf8').trim();
  assert.equal(smallest, `default-src 'none'; script-src ${lab.site.rare}`);
  assert.match(
    result.stdout,
    /2 of 3 sources are never needed: script-src 'self', script-src http:\/\/localhost:\d+/,
  );
});

test('a config that is not an ES module of its own is read the same', slow, async () => {
  const plain = join(lab.directory, 'plain.config.ts');
  writeFileSync(
    plain,
    "export default { testMatch: ['home.spec.ts', 'shop.spec.ts'], timeout: 120000, expect: { timeout: 20000 } };\n",
  );
  const result = await run(
    ['run', '--site', 'SITE', '--scripts', scripts, '--config', plain, '--browsers', 'chromium'],
    good,
  );
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /without policy 2 of 2 pass {3}with policy 2 of 2 pass/);
});

async function stillRunning(): Promise<string> {
  for (let look = 0; look < 40; look += 1) {
    try {
      execFileSync('pgrep', ['-f', lab.directory], { encoding: 'utf8' });
    } catch {
      return '';
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return execFileSync('pgrep', ['-fl', lab.directory], { encoding: 'utf8' });
}

test(
  'a run that is ended with a signal stops the browsers and removes its files',
  slow,
  async () => {
    const result = await run(
      ['run', '--site', 'SITE', '--scripts', join(fixtures, 'sleepy'), '--browsers', 'chromium'],
      good,
      {
        after: 6000,
        signal: 'SIGTERM',
      },
    );
    assert.equal(result.status, 143, result.stdout + result.stderr);
    assert.deepEqual(lab.leftovers(), []);
    assert.equal(await stillRunning(), '');
  },
);

test(
  'a browser that is not installed is named with the command that installs it',
  slow,
  async () => {
    const result = await lab.cspprove(
      [
        'run',
        '--site',
        'SITE',
        '--scripts',
        join(scripts, 'home.spec.ts'),
        '--browsers',
        'chromium',
        '--config',
        config,
      ],
      good,
      undefined,
      { PLAYWRIGHT_BROWSERS_PATH: join(lab.directory, 'no-browsers') },
    );
    assert.equal(result.status, 3, result.stdout);
    assert.match(
      result.stdout,
      /chromium did not run: chromium is not installed: run npx playwright install chromium/,
    );
  },
);
