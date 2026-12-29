import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fixtures, type Harness, harness, type Stop } from './harness.ts';

const every = process.env['CI'] === undefined ? ['chromium'] : ['chromium', 'firefox', 'webkit'];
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
  const withConfig = args.includes('--config') ? args : [...args, '--config', config];
  const withBrowsers = withConfig.includes('--browsers')
    ? withConfig
    : [...withConfig, '--browsers', every.join(',')];
  return lab.cspprove(withBrowsers, policy, stop);
}

function document(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text);
  assert.ok(typeof value === 'object' && value !== null);
  return Object.fromEntries(Object.entries(value));
}

test('a policy that lets every script pass, a page that no script visits', slow, async () => {
  const result = await run(
    ['run', '--site', 'SITE', '--scripts', scripts, '--browsers', every.join(','), '--json'],
    good,
  );
  const report = document(result.stdout);
  assert.equal(report['outcome'], 'holds');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(report['engines'], [
    ...every.map((engine) => ({
      engine,
      without: { passed: 7, total: 7 },
      with: { passed: 7, total: 7 },
    })),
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
      ['run', '--site', 'SITE', '--scripts', scripts, '--browsers', every.join(',')],
      bad,
    );
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /with policy 6 of 7 pass/);
    assert.match(
      result.stdout,
      /checkout\.spec\.ts:3 {2}[a-z, ]+ {2}script-src-elem refused http:\/\/localhost:\d+\/pay\.js/,
    );
    assert.match(
      result.stdout,
      /img-src http:\/\/localhost:\d+\/decor\.png {2}on \/silent {2}[a-z, ]+ {2}seen by silent\.spec\.ts:3/,
    );
    assert.match(result.stdout, /^does not hold: 1 script fail and 2 things refused$/m);
    assert.doesNotMatch(result.stdout, /^holds for/m);
  },
);

test('a script that asks to bypass the policy is not believed', slow, async () => {
  const lacking = good.replace(' PAY', '');
  const result = await run(
    ['run', '--site', 'SITE', '--scripts', join(fixtures, 'bypass'), '--browsers', every.join(',')],
    lacking,
  );
  assert.equal(result.status, 1, result.stdout);
  assert.match(
    result.stdout,
    /bypass\.spec\.ts asks for bypassCSP: it is switched off during the run/,
  );
  assert.match(
    result.stdout,
    /bypass\.spec\.ts:5 {2}[a-z, ]+ {2}script-src-elem refused http:\/\/localhost:\d+\/pay\.js/,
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
      every.join(','),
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
    /cookie\.spec\.ts:3 {2}[a-z, ]+ {2}img-src refused http:\/\/localhost:\d+\/decor\.png/,
  );
});

test(
  'the policy of the site is taken out, a meta policy is named, a static nonce is found',
  slow,
  async () => {
    const nonce = "default-src 'none'; script-src 'nonce-fixed'; img-src 'self'";
    const result = await run(
      [
        'run',
        '--site',
        'SITE',
        '--scripts',
        join(fixtures, 'pages'),
        '--browsers',
        every.join(','),
      ],
      nonce,
    );
    assert.equal(result.status, 0, result.stdout);
    assert.match(result.stdout, /^holds for 2 scripts/m);
    assert.match(result.stdout, /the policy of the site was taken out first on 1 page: \/own-csp/);
    assert.match(
      result.stdout,
      /a policy in a meta element was taken out first on 1 page: \/meta-csp/,
    );
    assert.match(result.stdout, /the nonce is the same in two loads of \/nonce-static/);
    assert.match(
      result.stdout,
      /high {2}script-src {2}a nonce written in the policy is the same in every answer/,
    );
  },
);

test('scripts that open no browser prove nothing', slow, async () => {
  const result = await run(
    ['run', '--site', 'SITE', '--scripts', join(fixtures, 'empty'), '--browsers', every.join(',')],
    good,
  );
  assert.equal(result.status, 3, result.stdout);
  assert.match(result.stdout, /no page of the site was loaded/);
  assert.match(result.stdout, /pages the scripts visited: 0/);
  assert.doesNotMatch(result.stdout, /^holds for/m);
});

test('a run that takes too long is stopped, and nothing of it is left', slow, async () => {
  const result = await run(
    [
      'run',
      '--site',
      'SITE',
      '--scripts',
      scripts,
      '--browsers',
      every.join(','),
      '--timeout',
      '1',
    ],
    good,
  );
  assert.equal(result.status, 3, result.stdout);
  assert.match(result.stdout, /ran longer than 1 seconds and was stopped/);
  assert.equal(await stillRunning(), '');
});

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
      every.join(','),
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
      [
        'run',
        '--site',
        'SITE',
        '--scripts',
        scripts,
        '--config',
        only,
        '--browsers',
        every.join(','),
      ],
      smallest,
    );
    assert.equal(again.status, 0, again.stdout);
    const without = smallest.replace(` ${lab.site.pay}`, '');
    assert.notEqual(without, smallest, 'the policy had no source for the payment script');
    const missing = await run(
      [
        'run',
        '--site',
        'SITE',
        '--scripts',
        scripts,
        '--config',
        only,
        '--browsers',
        every.join(','),
      ],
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
      [
        'run',
        '--site',
        'SITE',
        '--scripts',
        join(fixtures, 'flood'),
        '--browsers',
        every.join(','),
      ],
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
      every.join(','),
      '--repeat',
      '3',
    ],
    "default-src 'none'; script-src 'self' PAY RARE; img-src 'self'",
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const smallest = readFileSync(join(result.out, 'policy.min.txt'), 'utf8').trim();
  assert.match(
    smallest,
    new RegExp(`^default-src 'none'; script-src ${lab.site.rare}; img-src '(self|none)'$`, 'u'),
  );
  assert.ok(!smallest.includes(lab.site.pay));
});

test('a config that is not an ES module of its own is read the same', slow, async () => {
  const plain = join(lab.directory, 'plain.config.ts');
  writeFileSync(
    plain,
    "export default { testMatch: ['home.spec.ts', 'shop.spec.ts'], timeout: 120000, expect: { timeout: 20000 } };\n",
  );
  const result = await run(
    [
      'run',
      '--site',
      'SITE',
      '--scripts',
      scripts,
      '--config',
      plain,
      '--browsers',
      every.join(','),
    ],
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
      [
        'run',
        '--site',
        'SITE',
        '--scripts',
        join(fixtures, 'sleepy'),
        '--browsers',
        every.join(','),
      ],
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

const own = "default-src 'self'";
const named = (name: string) => ['run', '--site', 'SITE', '--scripts', join(fixtures, name)];

test(
  'a page reached through a redirect is tested under the policy, and the script does not fail',
  slow,
  async () => {
    const result = await run(named('redirect'), own);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /img-src http:\/\/localhost:\d+\/landed\.png {2}on \/landed/);
    assert.doesNotMatch(result.stdout, /reached through a redirect|fails under the policy/);
  },
);

test(
  'a link that opens a new tab works, and the page of the tab is under the policy',
  slow,
  async () => {
    const result = await run(named('popup'), own);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /img-src http:\/\/localhost:\d+\/landed\.png {2}on \/landed/);
    assert.doesNotMatch(result.stdout, /without the policy/);
  },
);

test('a site that only reports does not hide what the policy refuses', slow, async () => {
  const result = await run(named('readonly'), own);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /img-src http:\/\/localhost:\d+\/ro\.png {2}on \/ro/);
});

test('a frame with its own document is looked at in every browser', slow, async () => {
  const result = await run(named('srcdoc'), own);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /srcdoc\.png/);
});

test(
  'a worker from a blob is found, or not proven where the browser does not report',
  slow,
  async () => {
    const result = await run(
      named('worker'),
      "default-src 'self'; script-src 'self'; worker-src blob:; script-src-elem 'self' 'unsafe-inline'",
    );
    assert.notEqual(result.status, 0, result.stdout);
    assert.doesNotMatch(result.stdout, /^holds for/m);
    if (every.includes('chromium')) {
      assert.match(result.stdout, /w\.json/);
    }
  },
);

test('a script that clears the routes is not proven', slow, async () => {
  const result = await run(named('unroute'), own);
  assert.equal(result.status, 3, result.stdout);
  assert.doesNotMatch(result.stdout, /^holds for/m);
});

test(
  'a nonce that changes with every load cannot be proven, and has an exit code of its own',
  slow,
  async () => {
    const result = await run(named('nonce'), "script-src 'nonce-abc' 'strict-dynamic'");
    assert.equal(result.status, 4, result.stdout);
    assert.match(result.stdout, /^cannot be proven: .*nonce/m);
  },
);

test('two scripts with one line and one title are told apart by their groups', slow, async () => {
  const result = await run(named('same'), own);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /without policy 2 of 2 pass {3}with policy 2 of 2 pass/);
  assert.match(result.stdout, /img-src .*\/img\.png {2}on \/img /);
  assert.doesNotMatch(result.stdout, /more than once/);
});

test('a host without a scheme refuses in every browser', slow, async () => {
  const result = await run(
    named('e2e'),
    `default-src 'self'; script-src 'self' 'unsafe-inline' ${lab.site.cdn.replace('http://', '')} ${lab.site.pay.replace('http://', '')} ${lab.site.rare.replace('http://', '')}; style-src 'self' 'unsafe-inline'; img-src 'self' data:`,
  );
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /img-src http:\/\/localhost:\d+\/pic\.png/);
});

const names = (list: string[]) => list.join(', ');
const unless = (...gone: string[]) => every.filter((engine) => !gone.includes(engine));
/** The line of one refusal names the browsers that found it: all that were asked, not one of them. */
const found = (source: string, engines: string[]) =>
  new RegExp(`${source} {2}${names(engines)}( {2}|\\n)`, 'u');
const eachSeen = (out: string, source: string, engines: string[]) => {
  for (const engine of engines) {
    assert.match(out, new RegExp(`${source} {2}[^\\n]*\\b${engine}\\b`, 'u'), engine);
  }
};

for (const one of [
  { name: 'form', source: '\\/in\\.png {2}on \\/in', engines: every },
  { name: 'redirframe', source: '\\/landed\\.png {2}on \\/landed', engines: every },
  {
    name: 'written',
    source: '\\/written\\.png {2}on (\\/written|about:)',
    engines: every,
    apart: true,
  },
  { name: 'rewrite', source: '\\/rewrite\\.png {2}on \\/rewrite', engines: every },
  { name: 'stops', source: '\\/stops\\.png {2}on \\/stops', engines: every },
  { name: 'obj', source: '\\/landed\\.png {2}on \\/landed', engines: unless('firefox') },
]) {
  test(
    `a refusal on ${one.name} is found in every browser that can, and the script does not fail`,
    slow,
    async () => {
      const result = await run(named(one.name), own);
      assert.equal(result.status, 1, result.stdout);
      if (one.apart) eachSeen(result.stdout, one.source, one.engines);
      else assert.match(result.stdout, found(one.source, one.engines));
      if (one.name === 'obj' && every.includes('firefox')) {
        assert.match(
          result.stdout,
          /firefox: \/landed was in (object|embed) and not answered by the hook/,
        );
      }
      assert.doesNotMatch(result.stdout, /fails under the policy|without the policy/);
      assert.doesNotMatch(result.stdout, /reached through a redirect/);
    },
  );
}

test('a frame that may not be framed is found by the report of the browser', slow, async () => {
  const result = await run(named('embed2'), "default-src 'self'; frame-ancestors 'none'");
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, /frame-ancestors /);
});

test(
  'a shared worker from a blob is found where the browser reports, and not proven in webkit',
  slow,
  async () => {
    const result = await run(named('shared'), "default-src 'self'; worker-src blob:");
    assert.notEqual(result.status, 0, result.stdout);
    assert.doesNotMatch(result.stdout, /^holds for/m);
    eachSeen(result.stdout, 'shared\\.json {2}on \\S+', unless('webkit'));
    if (every.includes('webkit')) {
      assert.match(
        result.stdout,
        /webkit: a SharedWorker was started: webkit does not report what a worker refuses/,
      );
    }
  },
);

test(
  'a script that reads the address at once after a redirect passes in both runs',
  slow,
  async () => {
    const result = await run(named('redirframe'), own);
    assert.doesNotMatch(result.stdout, /without the policy/);
    assert.match(result.stdout, /without policy 1 of 1 pass {3}with policy 1 of 1 pass/);
  },
);

test('a worker with a script of the site is under the policy too', slow, async () => {
  const result = await run(named('workerurl'), own);
  assert.notEqual(result.status, 0, result.stdout);
  assert.doesNotMatch(result.stdout, /^holds for/m);
  if (every.includes('chromium')) {
    assert.match(result.stdout, /wscript\.json/);
  }
});

test(
  'a script of the site that redirects to another origin is found in every browser',
  slow,
  async () => {
    const result = await run(named('jsredir'), own);
    assert.equal(result.status, 1, result.stdout);
    assert.match(
      result.stdout,
      found('script-src-elem http:\\/\\/127\\.0\\.0\\.1:\\d+\\/r\\.js {2}on \\/jsredir', every),
    );
  },
);

test('a redirect with an empty answer, as Django sends it, is proven', slow, async () => {
  const result = await run(named('dj'), own);
  assert.doesNotMatch(result.stdout, /too large/);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stdout, found('\\/in\\.png {2}on \\/in', every));
});

test('signing in at another origin and coming back is quick and proven', slow, async () => {
  const result = await run(named('sso'), own);
  assert.equal(result.status, 0, result.stdout);
  assert.match(
    result.stdout,
    new RegExp(`^holds for 1 script and \\d+ pages? in ${names(every)}$`, 'mu'),
  );
});
