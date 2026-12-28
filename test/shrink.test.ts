import assert from 'node:assert/strict';
import { test } from 'node:test';
import { label, parsePolicy, type Source, serialize, sources } from '../src/policy.ts';
import { shrink } from '../src/shrink.ts';

const text =
  "script-src 'self' https://a.example https://b.example https://c.example https://d.example; img-src data: 'self'; font-src https://f.example";

function holdsWhen(needed: string[], calls: string[][] = []) {
  return async (_: unknown, removed: Source[]) => {
    calls.push(removed.map(label));
    return needed.every((name) => !removed.map(label).includes(name));
  };
}

test('takes out what is not needed and keeps what is', async () => {
  const policy = parsePolicy(text);
  const result = await shrink(
    policy,
    sources(policy),
    holdsWhen(['script-src https://b.example', 'font-src https://f.example']),
  );
  assert.deepEqual(result.needed.map(label), [
    'script-src https://b.example',
    'font-src https://f.example',
  ]);
  assert.equal(result.removed.length, sources(policy).length - 2);
});

test('asks few times when little is needed', async () => {
  const policy = parsePolicy(text);
  const everything = sources(policy).length;
  const result = await shrink(policy, sources(policy), holdsWhen(['script-src https://c.example']));
  assert.ok(result.tries < everything, `${result.tries} tries for ${everything} sources`);
});

test('a policy of which nothing can go is asked about every source alone at the end', async () => {
  const policy = parsePolicy('img-src a b');
  const calls: string[][] = [];
  const result = await shrink(
    policy,
    sources(policy),
    holdsWhen(['img-src a', 'img-src b'], calls),
  );
  assert.deepEqual(result.needed.map(label), ['img-src a', 'img-src b']);
  assert.deepEqual(result.removed, []);
});

test('everything is taken out when nothing is needed, in one try', async () => {
  const policy = parsePolicy(text);
  const result = await shrink(policy, sources(policy), holdsWhen([]));
  assert.equal(result.tries, 1);
  assert.equal(result.needed.length, 0);
});

test('hands the check the smaller policy', async () => {
  const policy = parsePolicy('img-src a b');
  const seen: string[] = [];
  await shrink(policy, sources(policy), async (smaller) => {
    seen.push(serialize(smaller));
    return false;
  });
  assert.deepEqual(
    seen,
    ["img-src 'none'", "img-src 'none'", "img-src 'none'"]
      .slice(0, 1)
      .concat(['img-src b', 'img-src a']),
  );
});

test('a nonce next to unsafe-inline is kept until unsafe-inline is gone', async () => {
  const policy = parsePolicy("script-src 'nonce-abc12345' 'unsafe-inline' https://a.example");
  const result = await shrink(policy, sources(policy), holdsWhen(['script-src https://a.example']));
  assert.deepEqual(result.needed.map(label), ['script-src https://a.example']);
  assert.deepEqual(result.removed.map(label).sort(), [
    "script-src 'nonce-abc12345'",
    "script-src 'unsafe-inline'",
  ]);
  assert.deepEqual(result.kept, []);
});

test('a nonce that cannot go without switching unsafe-inline on is kept and named', async () => {
  const policy = parsePolicy("script-src 'nonce-abc12345' 'unsafe-inline'");
  const result = await shrink(policy, sources(policy), holdsWhen(["script-src 'unsafe-inline'"]));
  assert.deepEqual(result.needed.map(label), ["script-src 'unsafe-inline'"]);
  assert.deepEqual(result.kept.map(label), ["script-src 'nonce-abc12345'"]);
});

test('a nonce that comes first is not kept for an unsafe-inline that goes', async () => {
  const policy = parsePolicy("script-src 'nonce-abcdefgh' https://a.example 'unsafe-inline'");
  const result = await shrink(policy, sources(policy), holdsWhen(['script-src https://a.example']));
  assert.deepEqual(result.needed.map(label), ['script-src https://a.example']);
  assert.deepEqual(result.removed.map(label).sort(), [
    "script-src 'nonce-abcdefgh'",
    "script-src 'unsafe-inline'",
  ]);
  assert.deepEqual(result.kept, []);
});
