import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { collect, EngineError, type Found, locate } from '../src/engine.ts';

const report = {
  suites: [
    {
      specs: [],
      suites: [
        {
          specs: [
            {
              title: 'pays',
              file: 'pay.spec.ts',
              line: 18,
              tests: [
                {
                  projectName: 'scripts',
                  status: 'unexpected',
                  results: [
                    {
                      status: 'failed',
                      startTime: '2026-12-28T10:00:00.000Z',
                      duration: 1500,
                      error: {
                        message:
                          '\u001b[31mError: page.goto failed at https://shop.example/pay?token=SECRETTOKEN456\nCookie: session=SECRETCOOKIE123\u001b[0m',
                      },
                    },
                  ],
                },
                {
                  projectName: 'scripts',
                  status: 'skipped',
                  results: [
                    { status: 'skipped', startTime: '2026-12-28T10:00:03.000Z', duration: 0 },
                  ],
                },
              ],
            },
            { title: 'broken', file: 'x.spec.ts', tests: [] },
          ],
        },
      ],
    },
  ],
};

test('reads results from nested suites, with the time of each', () => {
  const found: Found[] = [];
  collect(report, found, (file) => file);
  assert.equal(found.length, 2);
  assert.deepEqual(
    found.map(({ project, script }) => [project, script.label, script.status]),
    [
      ['scripts', 'pay.spec.ts:18', 'failed'],
      ['scripts', 'pay.spec.ts:18', 'skipped'],
    ],
  );
  assert.equal(found[0]?.script.end, Date.parse('2026-12-28T10:00:01.500Z'));
});

test('an error message loses colours, addresses with queries and cookies', () => {
  const found: Found[] = [];
  collect(report, found, (file) => file);
  const error = found[0]?.script.error ?? '';
  assert.equal(error, 'Error: page.goto failed at https://shop.example/pay');
});

test('a cookie on a line of its own is hidden too', () => {
  const found: Found[] = [];
  const spec = {
    title: 't',
    file: 'a.spec.ts',
    line: 1,
    tests: [
      {
        projectName: 'scripts',
        results: [
          {
            status: 'failed',
            startTime: '2026-12-28T10:00:00.000Z',
            duration: 1,
            error: { message: '\nCookie: session=SECRETCOOKIE123' },
          },
        ],
      },
    ],
  };
  collect({ specs: [spec] }, found, (file) => file);
  assert.ok(!(found[0]?.script.error ?? '').includes('SECRETCOOKIE123'));
  assert.match(found[0]?.script.error ?? '', /^Cookie: hidden$/);
});

test('things that are not a report give no results', () => {
  for (const value of [
    undefined,
    null,
    3,
    'x',
    [],
    { suites: 'no' },
    { suites: [{ specs: [{ title: 3 }] }] },
  ]) {
    const found: Found[] = [];
    collect(value, found, (file) => file);
    assert.deepEqual(found, []);
  }
});

test('says that Playwright is missing for scripts that have none', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cspprove-engine-'));
  try {
    assert.throws(
      () => locate(directory),
      (error) =>
        error instanceof EngineError && /@playwright\/test is not installed/.test(error.message),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('scripts of one file are told apart by the titles of the groups around them', () => {
  const result = (title: string) => ({
    title,
    file: 'a.spec.ts',
    line: 5,
    tests: [
      {
        projectName: 'scripts',
        results: [{ status: 'passed', startTime: '2026-12-28T10:00:00.000Z', duration: 1 }],
      },
    ],
  });
  const report = {
    suites: [
      {
        title: 'a.spec.ts',
        suites: [
          { title: 'en', specs: [result('shows')] },
          { title: 'nl', specs: [result('shows')] },
        ],
      },
    ],
  };
  const found: Found[] = [];
  collect(report, found, (file) => file);
  assert.deepEqual(
    found.map(({ script }) => script.key),
    ['a.spec.ts:5 en > shows', 'a.spec.ts:5 nl > shows'],
  );
  assert.deepEqual(
    found.map(({ script }) => script.duplicate),
    [false, false],
  );
});

test('two scripts with one name stay two, and are marked', () => {
  const same = {
    title: 'shows',
    file: 'a.spec.ts',
    line: 5,
    tests: [
      {
        projectName: 'scripts',
        results: [{ status: 'passed', startTime: '2026-12-28T10:00:00.000Z', duration: 1 }],
      },
    ],
  };
  const found: Found[] = [];
  collect({ specs: [same, same] }, found, (file) => file);
  assert.equal(found.length, 2);
  assert.deepEqual(
    found.map(({ script }) => script.duplicate),
    [true, true],
  );
  assert.notEqual(found[0]?.script.key, found[1]?.script.key);
});
