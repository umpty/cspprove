import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { run, type World } from '../src/run.ts';
import { library, runner } from './fake.ts';

const site = 'http://127.0.0.1:3999';
const policy = "default-src 'self'; img-src data:";
let project: string;

before(() => {
  project = mkdtempSync(join(tmpdir(), 'cspprove-hook-'));
  mkdirSync(join(project, 'node_modules', 'playwright-core'), { recursive: true });
  mkdirSync(join(project, 'node_modules', '@playwright', 'test'), { recursive: true });
  mkdirSync(join(project, 'e2e'));
  writeFileSync(join(project, 'node_modules', 'playwright-core', 'index.js'), library);
  writeFileSync(
    join(project, 'node_modules', '@playwright', 'test', 'package.json'),
    JSON.stringify({ name: '@playwright/test', exports: { './cli': './cli.js' } }),
  );
  writeFileSync(join(project, 'node_modules', '@playwright', 'test', 'cli.js'), runner);
  writeFileSync(join(project, 'e2e', 'one.spec.ts'), '');
  writeFileSync(join(project, 'policy.txt'), policy);
});

after(() => {
  rmSync(project, { recursive: true, force: true });
});

interface Went {
  status: number;
  out: string;
  err: string;
  driven: Record<string, unknown>;
  files: string;
}

async function go(mode: string, ...more: string[]): Promise<Went> {
  return went('run', mode, more);
}

async function went(command: string, mode: string, more: string[]): Promise<Went> {
  let out = '';
  let err = '';
  const world: World = {
    out: { write: (text) => (out += text) },
    err: { write: (text) => (err += text) },
    cleanup: new Set(),
  };
  process.env['STUB'] = mode;
  process.env['DRIVEN'] = join(project, 'driven.json');
  rmSync(join(project, 'driven.json'), { force: true });
  const report = join(project, `report-${mode}`);
  const status = await run(
    [
      command,
      '--site',
      site,
      '--policy',
      join(project, 'policy.txt'),
      '--scripts',
      join(project, 'e2e'),
      '--browsers',
      'chromium',
      '--out',
      report,
      ...more,
    ],
    world,
  );
  let driven: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(readFileSync(join(project, 'driven.json'), 'utf8'));
    driven =
      typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {};
  } catch {
    driven = {};
  }
  const files = readdirSync(report)
    .map((name) => readFileSync(join(report, name), 'utf8'))
    .join('\n');
  return { status, out, err, driven, files };
}

function at(value: unknown, ...path: string[]): unknown {
  let found = value;
  for (const key of path) {
    found = typeof found === 'object' && found !== null ? Reflect.get(found, key) : undefined;
  }
  return found;
}

test('the hook answers a page with the policy and nothing else of the site', async () => {
  const went = await go('drive');
  const fulfilled = at(went.driven, 'calls', 'shop', '0', '1');
  assert.equal(at(fulfilled, 'status'), 200);
  const headers = at(fulfilled, 'headers');
  assert.match(
    String(at(headers, 'content-security-policy')),
    new RegExp(`^${policy}; report-uri http://127\\.0\\.0\\.1:\\d+/r/chromium-`, 'u'),
  );
  assert.ok(
    !/http-equiv/iu.test(String(at(fulfilled, 'body'))),
    'the policy in the meta element is gone',
  );
  assert.equal(at(headers, 'content-length'), undefined);
  assert.equal(at(headers, 'content-encoding'), undefined);
  assert.equal(at(headers, 'set-cookie'), 'a=1');
  assert.deepEqual(at(went.driven, 'calls', 'picture'), [['fallback']]);
  assert.deepEqual(at(went.driven, 'calls', 'broken'), [['abort']]);
  assert.deepEqual(at(went.driven, 'calls', 'huge'), [['abort']]);
  assert.equal(at(went.driven, 'calls', 'frame', '0', '0'), 'fulfill');
  const canary = at(went.driven, 'calls', 'canary', '0', '1', 'headers', 'content-security-policy');
  assert.match(String(canary), /^default-src 'none'; report-uri http:\/\/127\.0\.0\.1:\d+\/r\//);
});

test('chromium is started with the checks of local networks off and the sound off, next to what the script asked for', async () => {
  const went = await go('drive');
  assert.deepEqual(at(went.driven, 'args'), [
    '--keep',
    '--disable-features=Existing,LocalNetworkAccessChecks',
    '--mute-audio',
  ]);
});

test('every context gets the policy and service workers blocked, whatever the script asked for', async () => {
  const went = await go('drive');
  assert.deepEqual(at(went.driven, 'options'), {
    bypassCSP: false,
    locale: 'nl',
    serviceWorkers: 'block',
  });
  assert.deepEqual(at(went.driven, 'persistent'), {
    bypassCSP: false,
    locale: 'fr',
    serviceWorkers: 'block',
  });
});

test('what the run says about pages, refusals and the hook of the scripts', async () => {
  const went = await go('drive');
  assert.equal(went.status, 1, went.out);
  assert.match(went.out, /the policy of the site was taken out first on \d+ pages?: \/shop/);
  assert.match(went.out, /a policy in a meta element was taken out first on \d+ pages?: \/shop/);
  assert.match(went.out, /script-src-elem http:\/\/cdn\.example\/a\.js {2}on \/shop {2}chromium/);
  assert.match(went.out, /script-src-elem inline {2}on \/shop {2}chromium/);
  assert.match(went.out, /script-src eval {2}on about: {2}chromium/);
  assert.doesNotMatch(went.out, /third\.example/);
  assert.match(
    went.out,
    /a script answered a page of the site by itself with a route, and that page carries no policy/,
  );
  assert.match(went.out, /a script used connect, a browser started elsewhere/);
  assert.match(went.out, /a script used connectOverCDP, a browser started elsewhere/);
  assert.match(went.out, /the nonce is the same in two loads of \/shop/);
  assert.match(went.out, /^a script asked for bypassCSP: it was switched off$/m);
});

test('a refusal is kept once however often it comes, and nothing with a secret in it', async () => {
  const went = await go('drive', '--json');
  const report: unknown = JSON.parse(went.out);
  const refused = at(report, 'refused');
  assert.ok(Array.isArray(refused));
  assert.equal(
    refused.filter((item) => at(item, 'blocked') === 'http://cdn.example/a.js').length,
    1,
  );
  for (const secret of ['SECRETQ', 'SECRETT']) {
    assert.ok(!(went.out + went.err + went.files).includes(secret), secret);
  }
});

test('a flood of refusals and of page loads is cut, said, and does not make the run pass', async () => {
  const went = await go('flood');
  assert.equal(went.status, 1);
  assert.match(went.out, /more different refusals than are kept in one process/);
  assert.match(went.out, /more page loads than are kept in one process/);
  assert.ok(went.out.split('\n').length < 150);
  assert.ok(statSync(join(project, 'report-flood', 'report.json')).size < 2_000_000);
});

test('scripts that never start a browser leave the canary alone, and nothing is proven', async () => {
  const went = await go('plain');
  assert.equal(went.status, 3, went.out);
  assert.match(
    went.out,
    /chromium did not run|no script started a browser|did not enforce the canary/,
  );
  assert.doesNotMatch(went.out, /^holds for/m);
});

test('a run without a report is not a run', async () => {
  const went = await go('no-report');
  assert.equal(went.status, 3, went.out);
  assert.match(went.out, /chromium did not run: Playwright wrote no report/);
});

test('events that are too large to read make the run unproven', async () => {
  const went = await go('big-events');
  assert.equal(went.status, 3, went.out);
  assert.match(went.out, /the events of the run are too large to read/);
});

test('a browser that is not installed says how to install it', async () => {
  const went = await go('not-installed');
  assert.equal(went.status, 3, went.out);
  assert.match(went.out, /chromium is not installed: run npx playwright install chromium/);
});

test('what Playwright says when it crashes is cut and cleaned', async () => {
  const went = await go('crash');
  assert.equal(went.status, 3, went.out);
  assert.match(went.out, /Error: something broke \| second line password=hidden/);
  assert.ok(!went.out.includes('hunter2secret'));
});

test('a run that takes too long is stopped with its children', async () => {
  const went = await go('sleep', '--timeout', '1');
  assert.equal(went.status, 3, went.out);
  assert.match(went.out, /ran longer than 1 seconds and was stopped/);
});

test('shrink stops each try at the first refusal and keeps what the refusal needs', async () => {
  writeFileSync(
    join(project, 'big.txt'),
    "default-src 'self'; img-src data: https://x.example; script-src 'self' https://y.example",
  );
  const result = await went('shrink', 'shrinkable', [
    '--policy',
    join(project, 'big.txt'),
    '--timeout',
    '30',
    '--repeat',
    '2',
  ]);
  assert.equal(result.status, 0, result.out);
  assert.match(result.out, /^holds for 1 script and 1 page in chromium$/m);
  assert.match(result.out, /^4 of 5 sources are never needed:/m);
  assert.match(result.out, /^needed: img-src data:$/m);
  assert.equal(
    readFileSync(join(project, 'report-shrinkable', 'policy.min.txt'), 'utf8').trim(),
    "default-src 'none'; img-src data:; script-src 'none'",
  );
});

test('a list of pages with a page of another site, a page that is none, or too many, is refused', async () => {
  const lists = [
    ['http://elsewhere.example/page\n', /is not on http:\/\/127\.0\.0\.1:3999/],
    ['http://[::1\n', /is not a page/],
    [
      `${'/page\n'.repeat(1)}${Array.from({ length: 5001 }, (_, index) => `/p${index}`).join('\n')}`,
      /more than 5000 pages/,
    ],
  ] as const;
  for (const [text, message] of lists) {
    writeFileSync(join(project, 'pages.txt'), text);
    const result = await go('plain', '--pages', join(project, 'pages.txt'));
    assert.equal(result.status, 2, result.err);
    assert.match(result.err, message);
  }
});

test('a page of the list that no script visited is named in the files of the report', async () => {
  writeFileSync(join(project, 'pages.txt'), '/shop\n/never\n');
  const result = await go('drive', '--pages', join(project, 'pages.txt'));
  assert.match(
    readFileSync(join(project, 'report-drive', 'coverage.txt'), 'utf8'),
    /\/never {2}not in chromium/,
  );
  assert.match(result.out, /1 page in your list that no script visits/);
});

test('a page reached through a redirect, or not answered by the hook, is named as not proven', async () => {
  const went = await go('drive');
  assert.match(
    went.out,
    /chromium: \/landed was reached through a redirect, so it carries no policy/,
  );
  assert.match(
    went.out,
    /chromium: \/gone-by-unroute was not answered by the hook, so it carries no policy/,
  );
  assert.doesNotMatch(went.out, /elsewhere\.example/);
  assert.doesNotMatch(went.out, /\/a\.png was/);
  assert.doesNotMatch(went.out, /\/shop was (not|reached)/);
});

test('a redirect of the site is always answered with a page that sends the browser on, before anything is fulfilled', async () => {
  const went = await go('drive');
  for (const name of ['redirect', 'webkitRedirect', 'posted']) {
    const calls = at(went.driven, 'calls', name);
    assert.ok(Array.isArray(calls) && calls.length === 1, `${name}: one answer`);
    const answer = at(calls, '0', '1');
    assert.equal(at(answer, 'status'), 200);
    assert.match(String(at(answer, 'body')), /http-equiv="refresh"/);
    assert.equal(at(answer, 'headers', 'location'), undefined);
    assert.match(
      String(at(answer, 'headers', 'content-security-policy')),
      new RegExp(`^${policy}`, 'u'),
    );
  }
});

test('a redirect that repeats the request is not proven', async () => {
  const went = await go('drive');
  assert.match(went.out, /chromium: \/redir3 answered 307: the request is made again as a GET/);
});

test('goto of a script waits for the page after the redirect', async () => {
  const went = await go('drive');
  assert.deepEqual(at(went.driven, 'waited'), ['landed']);
});

test('a tab that is opened has no frame to ask for, and still gets the policy', async () => {
  const went = await go('drive');
  assert.equal(at(went.driven, 'calls', 'popup', '0', '0'), 'fulfill');
});

test('a refusal of a document that is only called about is kept', async () => {
  const went = await go('drive');
  assert.match(went.out, /img-src http:\/\/x\.example\/s\.png {2}on about:/);
});

test('a worker is not proven in webkit, which does not report what it refuses, and not elsewhere', async () => {
  const went = await go('drive');
  assert.match(went.out, /a worker was started: webkit does not report what a worker refuses/);
  assert.match(went.out, /a SharedWorker was started: webkit does not report/);
  assert.doesNotMatch(went.out, /srcdoc/);
  const elsewhere = await go('noweb');
  assert.doesNotMatch(elsewhere.out, /worker was started/);
});

test('what a browser reports of a refusal arrives, also when the page did not tell it, without secrets', async () => {
  const went = await go('drive');
  assert.match(went.out, /img-src http:\/\/x\.example\/hidden\.png {2}on \/written {2}chromium/);
  assert.ok(!(went.out + went.files).includes('SECRETR'));
});

test('reports that do not arrive make the run not proven', async () => {
  const went = await go('noreports');
  assert.match(
    went.out,
    /chromium: the reports that the browser sends of a refusal did not arrive/,
  );
  assert.doesNotMatch(went.out, /^holds for/m);
});

test('every page of a context is asked a question before the context closes, so late refusals arrive', async () => {
  const went = await go('drive');
  assert.equal(at(went.driven, 'flushedBeforeClose'), true);
});

for (const [mode, what] of [
  ['silentfail', 'a script that fails under the smaller policy without a refusal'],
  ['skipped', 'a script that is skipped under the smaller policy'],
] as const) {
  test(`shrink never drops a source for ${what}`, async () => {
    writeFileSync(join(project, 'big.txt'), "default-src 'self'; img-src data: https://x.example");
    const result = await went('shrink', mode, [
      '--policy',
      join(project, 'big.txt'),
      '--repeat',
      '1',
    ]);
    assert.match(result.out, /^needed: .*img-src data:/m);
    assert.doesNotMatch(
      readFileSync(join(project, `report-${mode}`, 'policy.min.txt'), 'utf8'),
      /^default-src 'none'; img-src 'none'/,
    );
  });
}

test('shrink does not start when a script was skipped already', async () => {
  writeFileSync(join(project, 'none.txt'), "default-src 'self'");
  const result = await went('shrink', 'skipped', ['--policy', join(project, 'none.txt')]);
  assert.equal(result.status, 3, result.out);
  assert.doesNotMatch(result.out, /^shrink$/m);
});

test('a policy with sandbox in it is not proven, because what it blocks is not seen', async () => {
  writeFileSync(join(project, 'sandboxed.txt'), 'sandbox allow-scripts; img-src data:');
  const result = await went('run', 'shrinkable', ['--policy', join(project, 'sandboxed.txt')]);
  assert.equal(result.status, 3, result.out);
  assert.match(result.out, /sandbox is in the policy: what it blocks is not seen/);
  assert.doesNotMatch(result.out, /^holds for/m);
});

test('the script of a worker is answered with the policy, and a plain script is left alone', async () => {
  const went = await go('drive');
  const answer = at(went.driven, 'calls', 'worker', '0', '1');
  assert.equal(at(went.driven, 'calls', 'worker', '0', '0'), 'fulfill');
  assert.match(
    String(at(answer, 'headers', 'content-security-policy')),
    new RegExp(`^${policy}; report-uri`, 'u'),
  );
  assert.equal(at(went.driven, 'calls', 'plainScript', '0', '0'), 'fallback');
  assert.match(
    String(
      at(went.driven, 'calls', 'chromiumWorker', '0', '1', 'headers', 'content-security-policy'),
    ),
    new RegExp(`^${policy}; report-uri`, 'u'),
  );
});

test('a page that went on while it was answered is no failure, anything else is said', async () => {
  const went = await go('drive');
  assert.deepEqual(at(went.driven, 'calls', 'gone'), [['abort']]);
  assert.match(went.out, /a page could not be answered by the hook \(something odd\)/);
  assert.doesNotMatch(went.out, /disposed/);
});

test('a script of the site that redirects is handed on to the browser, and said', async () => {
  const went = await go('drive');
  assert.deepEqual(at(went.driven, 'calls', 'scriptRedirect'), [['continue']]);
  assert.match(went.out, /\/js\/r\.js is a script of the site that redirects/);
});

test('an empty answer is no page that is too large, a large one is said', async () => {
  const went = await go('drive');
  assert.doesNotMatch(went.out, /\/login2 is too large/);
  assert.match(went.out, /\/big is too large to take a policy in a meta element out of/);
});

test('a script that goes to another origin to sign in is not held up', async () => {
  const went = await go('drive');
  assert.equal(at(went.driven, 'leftAtOnce'), true);
  assert.equal(at(went.driven, 'waitedAbroad'), undefined);
});

test('a page of the site in object or embed that the hook did not answer is not proven', async () => {
  const went = await go('drive');
  assert.match(
    went.out,
    /\/in-object was in object and not answered by the hook, so it carries no policy/,
  );
});
