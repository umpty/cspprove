import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assess } from '../src/lint.ts';
import { parsePolicy } from '../src/policy.ts';
import {
  type Coverage,
  coverageFile,
  exitCode,
  json,
  outcomeOf,
  type Report,
  save,
  text,
} from '../src/report.ts';
import { judge } from '../src/verdict.ts';
import { refused, run, script } from './runs.ts';

const coverage: Coverage = {
  visited: [{ path: '/', engines: ['chromium'] }],
  unvisited: [],
  listed: true,
};

function report(partial: Partial<Report> = {}): Report {
  const same = [script('a.spec.ts:3', 'passed', 100)];
  const judgement = judge([run('chromium', same)], [run('chromium', same)]);
  const exit = exitCode(judgement, coverage);
  return {
    command: 'run',
    version: '0.1.0',
    site: { origin: 'http://127.0.0.1:3000', kind: 'local' },
    policy: {
      file: 'policy.txt',
      sources: 2,
      left: [],
      strength: assess(parsePolicy("default-src 'none'; script-src 'self'")),
    },
    judgement,
    coverage,
    shrink: undefined,
    outcome: outcomeOf(exit),
    exit,
    notes: [],
    nonce: undefined,
    directory: 'cspprove-report',
    verbose: false,
    ...partial,
  };
}

test('says holds only with the number of scripts and pages it holds for', () => {
  assert.match(text(report()), /^holds for 1 script and 1 page in chromium$/m);
});

test('says what is not covered even when it holds', () => {
  assert.match(text(report()), /not covered\n {2}service workers are blocked/);
});

test('does not say holds when a page of the list is not visited', () => {
  const unvisited: Coverage = {
    ...coverage,
    unvisited: [{ path: '/rare', engines: ['chromium'] }],
  };
  const made = report({ coverage: unvisited, exit: 3, outcome: 'not proven' });
  assert.doesNotMatch(text(made), /^holds for/m);
  assert.match(text(made), /1 page in your list that no script visits/);
  assert.match(coverageFile(made), /\/rare {2}not in chromium/);
});

test('a refused thing is listed with its page and its script', () => {
  const same = [script('silent.spec.ts:3', 'passed', 100)];
  const judgement = judge(
    [run('chromium', same)],
    [run('chromium', same, [refused(300, '/silent', 'http://x.example/p.png')])],
  );
  const made = report({ judgement, exit: 1, outcome: 'fails' });
  assert.match(
    text(made),
    /img-src http:\/\/x\.example\/p\.png {2}on \/silent {2}chromium {2}seen by silent\.spec\.ts:3/,
  );
  assert.doesNotMatch(text(made), /^holds for/m);
});

test('the JSON has its version, its outcome and every list', () => {
  const value: unknown = JSON.parse(json(report()));
  assert.ok(typeof value === 'object' && value !== null);
  const fields = Object.keys(value);
  for (const name of [
    'version',
    'tool',
    'outcome',
    'exit',
    'engines',
    'failures',
    'refused',
    'notProven',
    'notCovered',
    'pages',
    'holdsFor',
    'shrink',
  ]) {
    assert.ok(fields.includes(name), name);
  }
});

test('a policy that is weak is said so, with the reason', () => {
  const weak = assess(parsePolicy("script-src 'unsafe-inline'"));
  const made = text(report({ policy: { file: 'p', sources: 1, left: [], strength: weak } }));
  assert.match(made, /^the policy is weak$/m);
  assert.match(made, /high {2}script-src/);
});

test('the files of a report are for the owner only', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cspprove-report-'));
  try {
    save(join(directory, 'out'), { 'coverage.txt': 'x\n' });
    assert.equal(statSync(join(directory, 'out')).mode % 0o1000, 0o700);
    assert.equal(statSync(join(directory, 'out', 'coverage.txt')).mode % 0o1000, 0o600);
    assert.equal(readFileSync(join(directory, 'out', 'coverage.txt'), 'utf8'), 'x\n');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('names with escape codes are written out in the text', () => {
  const same = [script('a\u001b[31m.spec.ts:3', 'failed', 100)];
  const judgement = judge(
    [run('chromium', [script('a\u001b[31m.spec.ts:3', 'passed', 100)])],
    [run('chromium', same)],
  );
  assert.ok(!text(report({ judgement })).includes('\u001b'));
});

test('quiet leaves the verdict and everything that was not proven or refused', () => {
  const unvisited: Coverage = {
    ...coverage,
    unvisited: [{ path: '/rare', engines: ['chromium'] }],
  };
  const made = report({ coverage: unvisited, exit: 3, outcome: 'not proven' });
  const short = text(made, true);
  assert.match(short, /^not proven\n {2}1 page in your list that no script visits/m);
  assert.match(short, /^not proven: it holds for 1 script and 1 page/m);
  assert.doesNotMatch(short, /service workers|chromium {2}without policy|^site /m);
});

test('a file that is a link is replaced by a file and the target is left alone', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cspprove-link-'));
  try {
    const target = join(directory, 'precious.txt');
    writeFileSync(target, 'keep');
    mkdirSync(join(directory, 'out'));
    symlinkSync(target, join(directory, 'out', 'coverage.txt'));
    save(join(directory, 'out'), { 'coverage.txt': 'new\n' });
    assert.equal(readFileSync(target, 'utf8'), 'keep');
    assert.equal(readFileSync(join(directory, 'out', 'coverage.txt'), 'utf8'), 'new\n');
    assert.deepEqual(readdirSync(join(directory, 'out')), ['coverage.txt']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a policy with only gaps is not called weak, and quiet leaves the strength to the verdict', () => {
  const gaps = assess(
    parsePolicy(
      "default-src 'none'; script-src 'self' http://dev.example; object-src 'none'; base-uri 'none'",
    ),
  );
  const made = report({ policy: { file: 'p', sources: 2, left: [], strength: gaps } });
  assert.match(text(made), /^the policy has gaps$/m);
  assert.doesNotMatch(text(made, true), /the policy has gaps/);
});

test('a nonce that cannot be proven has its own outcome, exit code and line', () => {
  const judgement = report().judgement;
  assert.equal(exitCode(judgement, coverage, true), 4);
  assert.equal(outcomeOf(4), 'cannot be proven');
  const made = report({ exit: 4, outcome: 'cannot be proven', nonce: 'the policy names a nonce' });
  assert.match(text(made), /^cannot be proven: the policy names a nonce$/m);
  assert.doesNotMatch(text(made), /^holds for/m);
  const value: unknown = JSON.parse(json(made));
  assert.ok(typeof value === 'object' && value !== null);
  assert.equal(Reflect.get(value, 'exit'), 4);
  assert.equal(Reflect.get(value, 'cannotProve'), 'the policy names a nonce');
});
