import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fixtures, type Harness, harness } from './harness.ts';
import { startWays, type Ways } from './ways-site.ts';

const every = ['chromium', 'firefox', 'webkit'];
const engines = process.env['CI'] === undefined ? ['chromium'] : every;
const policy =
  "default-src 'self' 'unsafe-inline'; worker-src 'self' blob:; frame-src 'self' blob:";

/** The rows of the table in the brief: the name of the row, and how it is tried. */
const ways: [row: string, way: string, spec: string, secure?: 'https'][] = [
  ['page of the site', 'top', 'visit'],
  ['frame of the site', 'frame', 'visit'],
  ['redirect within the site', 'redirect', 'visit'],
  ['away to another origin and back by a redirect', 'away', 'visit'],
  ['new tab', 'tab', 'visit'],
  ['page loaded ahead and then opened', 'ahead', 'visit'],
  ['site page in `object`', 'object', 'visit'],
  ['site page in `embed`', 'embed', 'visit'],
  ['frame that a script writes', 'written', 'visit'],
  ['frame of `srcdoc`', 'srcdoc', 'visit'],
  ['frame of a blob', 'blobframe', 'visit'],
  ['worker', 'worker', 'visit'],
  ['worker started by a worker', 'nested', 'visit'],
  ['worker from a blob', 'blobworker', 'visit'],
  ['`importScripts` in a worker', 'imported', 'visit'],
  ['shared worker', 'shared', 'visit'],
  ['shared worker whose script is redirected', 'sharedmoved', 'visit'],
  ['module loaded by `import`', 'module', 'visit'],
  ['script redirected to another origin', 'movedaway', 'visit'],
  ['page with a policy of its own in a meta element', 'meta', 'visit'],
  ['service worker', 'service', 'visit'],
  ['route of the script that lets the page through', 'top', 'continued'],
  ['route of the script that hands on the answer of the site', 'top', 'fetched'],
  ['routes cleared by the script', 'top', 'cleared'],
  ['page that a route of the script answers', 'top', 'fulfilled'],
  ['worker script that a route of the script answers', 'worker', 'fulfilledworker'],
  ['browser started elsewhere (`connect`)', 'top', 'elsewhere'],
  ['context with a proxy of its own', 'top', 'proxied'],
  ['https on this machine: page of the site', 'top', 'visit', 'https'],
  ['https on this machine: frame of the site', 'frame', 'visit', 'https'],
  ['https on this machine: worker', 'worker', 'visit', 'https'],
];

const table = new Map(
  (
    readFileSync(join(import.meta.dirname, '..', 'docs', 'brief.md'), 'utf8')
      .split('## How a document or script comes in without the policy')[1]
      ?.split('\n## ')[0] ?? ''
  )
    .split('\n')
    .filter((line) => line.startsWith('| ') && !/^\| (---|Way in)/u.test(line))
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .map((cells) => [cells[1] ?? '', cells.slice(2, 5)]),
);

let lab: Harness;
let plain: Ways;
let secure: Ways;

before(async () => {
  lab = await harness();
  plain = await startWays(false);
  secure = await startWays(true);
});

after(async () => {
  await lab.stop();
  await plain.close();
  await secure.close();
});

test('the table of the brief has the rows that are tried here, and no other', () => {
  assert.deepEqual(
    [...table.keys()],
    ways.map(([row]) => row),
  );
});

function cellOf(row: string, engine: string): string {
  return table.get(row)?.[every.indexOf(engine)] ?? '';
}

interface Came {
  status: number | null;
  refused: string[];
  unproven: string[];
}

async function tried(ways: Ways, engine: string, spec: string, way: string): Promise<Came> {
  ways.forget();
  const result = await lab.cspprove(
    [
      'run',
      '--site',
      ways.site,
      '--scripts',
      join(fixtures, 'ways', `${spec}.spec.ts`),
      '--config',
      join(fixtures, 'ways.config.ts'),
      '--browsers',
      engine,
      '--json',
    ],
    policy,
    undefined,
    { WAY: way },
  );
  const report: unknown = JSON.parse(result.stdout);
  const read = (name: string): unknown[] => {
    const value = Reflect.get(Object(report), name);
    return Array.isArray(value) ? value : [];
  };
  return {
    status: result.status,
    refused: read('refused').map((one) => String(Reflect.get(Object(one), 'blocked'))),
    unproven: read('notProven').map(String),
  };
}

for (const engine of engines) {
  /**
   * The cells that a run proves go into one run for each browser: each way has its own thing to load,
   * so each cell is still judged alone. A way that is not proven has a run of its own.
   */
  for (const https of [false, true]) {
    const here = ways.filter(
      ([row, , spec, secured]) =>
        spec === 'visit' && (secured === 'https') === https && cellOf(row, engine) !== 'not proven',
    );
    if (here.length === 0) {
      continue;
    }
    test(`the ${https ? 'https ' : ''}cells that ${engine} proves or does not run`, {
      timeout: 600_000,
    }, async () => {
      const site = https ? secure : plain;
      const came = await tried(site, engine, 'visit', here.map(([, way]) => way).join(','));
      const seen = `exit ${came.status}, ${came.refused.join(' ')}, ${came.unproven.join(' / ')}`;
      assert.deepEqual(came.unproven, [], seen);
      for (const [row, way] of here) {
        const cell = cellOf(row, engine);
        const target = way === 'movedaway' ? '/w/movedaway/r.js' : `/hit/${way}`;
        const refused = came.refused.some((address) => address.endsWith(target));
        assert.ok(cell === 'reported' || cell === 'does not run', `${row}: '${cell}'`);
        assert.equal(refused, cell === 'reported', `${row}: refused. ${seen}`);
        assert.equal(
          site.hits(way),
          cell === 'reported' ? 1 : 0,
          `${row}: loaded without the policy only. ${seen}`,
        );
      }
    });
  }
  for (const [row, way, spec, https] of ways) {
    const cell = cellOf(row, engine);
    if (spec === 'visit' && cell !== 'not proven') {
      continue;
    }
    test(`${row}, in ${engine}`, { timeout: 600_000 }, async () => {
      const site = https === undefined ? plain : secure;
      const came = await tried(site, engine, spec, way);
      const seen = `${cell}; exit ${came.status}, ${site.hits(way)} loads, ${came.refused.join(' ')}, ${came.unproven.join(' / ')}`;
      if (cell === 'not proven') {
        assert.ok(came.status === 3 || came.status === 1, seen);
        assert.ok(came.unproven.length > 0, seen);
        if (spec === 'fulfilledworker') {
          assert.match(came.unproven.join('\n'), /\/w\.js was not answered through cspprove/, seen);
        }
      } else {
        assert.equal(cell, 'reported', seen);
        assert.deepEqual(came.unproven, [], seen);
        assert.equal(came.refused.length, 1, seen);
        assert.equal(site.hits(way), 1, `loaded without the policy only: ${seen}`);
      }
    });
  }
}
