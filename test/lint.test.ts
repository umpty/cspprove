import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assess } from '../src/lint.ts';
import { parsePolicy } from '../src/policy.ts';

const ids = (text: string) => assess(parsePolicy(text)).findings.map(({ id }) => id);

test('a policy with unsafe-inline for scripts is never called solid', () => {
  for (const text of [
    "script-src 'unsafe-inline'",
    "default-src 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline'; object-src 'none'",
    "default-src 'self'; script-src 'unsafe-inline' https://cdn.example; base-uri 'none'",
  ]) {
    assert.equal(assess(parsePolicy(text)).solid, false, text);
  }
});

test('a script source that is known to be a way around is found', () => {
  assert.equal(
    assess(parsePolicy("script-src 'self' https://ajax.googleapis.com; object-src 'none'")).solid,
    false,
  );
  assert.equal(assess(parsePolicy("script-src 'self' *; object-src 'none'")).solid, false);
});

test('a plain policy has no known way around and is called that, nothing more', () => {
  assert.equal(
    assess(
      parsePolicy(
        "default-src 'none'; script-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'",
      ),
    ).solid,
    true,
  );
});

test('a nonce in the policy file is called static', () => {
  assert.ok(ids("script-src 'nonce-abcdefgh12345' 'strict-dynamic'").includes('static-nonce'));
});

test('a path in a host source does not promise what it seems to', () => {
  assert.ok(ids('script-src https://cdn.example/js/app.js').includes('path-after-redirect'));
  assert.ok(!ids("script-src https://cdn.example 'self'").includes('path-after-redirect'));
});

test('strict-dynamic makes host names for scripts dead weight', () => {
  assert.ok(
    ids("script-src 'nonce-abcdefgh12345' 'strict-dynamic' https://cdn.example").includes(
      'strict-dynamic-ignores-hosts',
    ),
  );
  assert.ok(
    !ids("script-src 'nonce-abcdefgh12345' 'strict-dynamic'").includes(
      'strict-dynamic-ignores-hosts',
    ),
  );
});

test('a directive named twice is said', () => {
  assert.ok(ids("img-src 'self'; img-src *").includes('repeated-directive'));
});

test('unsafe-inline for scripts and a nonce in the file are weak, an http source only has a gap', () => {
  assert.equal(
    assess(parsePolicy("script-src 'self' 'unsafe-inline'; object-src 'none'")).weak,
    true,
  );
  assert.equal(
    assess(parsePolicy("script-src 'nonce-abcdefgh12345'; object-src 'none'")).weak,
    true,
  );
  const gap = assess(
    parsePolicy(
      "default-src 'none'; script-src 'self' http://dev.example; object-src 'none'; base-uri 'none'",
    ),
  );
  assert.deepEqual([gap.weak, gap.solid], [false, false]);
});
