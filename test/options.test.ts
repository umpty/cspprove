import assert from 'node:assert/strict';
import { test } from 'node:test';
import { help, parse, readSmallFile, UsageError, usageLines } from '../src/options.ts';

const full = ['run', '--site', 'http://127.0.0.1:3000', '--policy', 'p.txt', '--scripts', 'e2e'];

test('reads a run', () => {
  const options = parse(full);
  assert.deepEqual(
    [options.command, options.site, options.policy, options.scripts],
    ['run', 'http://127.0.0.1:3000', 'p.txt', 'e2e'],
  );
  assert.deepEqual(options.browsers, ['chromium', 'firefox', 'webkit']);
  assert.equal(options.repeat, 3);
});

for (const [name, args, message] of [
  ['no command', [], /a command is needed/],
  ['an unknown command', ['crawl'], /not a command/],
  ['an option that is only a prefix', [...full, '--prod'], /Unknown option/],
  ['a missing policy', ['run', '--site', 'x', '--scripts', 'y'], /--policy is needed/],
  ['a missing site', ['run', '--policy', 'p', '--scripts', 'y'], /--site and --scripts/],
  [
    'a browser that does not exist',
    [...full, '--browsers', 'chromium,edge'],
    /--browsers is a list/,
  ],
  ['a browser twice', [...full, '--browsers', 'webkit,webkit'], /each once/],
  ['a repeat of zero', [...full, '--repeat', '0'], /--repeat is a whole number/],
  ['a timeout that is text', [...full, '--timeout', 'soon'], /--timeout is a whole number/],
  ['quiet and verbose together', [...full, '--quiet', '--verbose'], /do not go together/],
  ['an extra argument', [...full, 'more'], /unexpected argument/],
] as const) {
  test(`refuses ${name}`, () => {
    assert.throws(
      () => parse([...args]),
      (error) => error instanceof UsageError && message.test(error.message),
    );
  });
}

test('check needs only a policy', () => {
  assert.equal(parse(['check', '--policy', 'p.txt']).command, 'check');
});

test('help and version need nothing else', () => {
  assert.equal(parse(['--help']).help, true);
  assert.equal(parse(['--version']).version, true);
});

test('the usage names every exit code', () => {
  for (const word of ['0 holds', '1 does not hold', '2 wrong usage', '3 not proven']) {
    assert.ok(help.includes(word), word);
  }
});

test('a file that is too large or missing is a usage error', () => {
  assert.throws(() => readSmallFile('/nonexistent/cspprove', 10, 'the policy'), UsageError);
  assert.throws(() => readSmallFile(import.meta.filename, 10, 'the policy'), /larger than/);
});

test('a wrong call shows the usage lines and not the whole help', () => {
  assert.match(usageLines, /^usage: cspprove run/);
  assert.ok(!usageLines.includes('exit codes'));
  assert.ok(usageLines.split('\n').length < 8);
});
