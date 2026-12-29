import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  forTest,
  label,
  loosens,
  PolicyError,
  parsePolicy,
  serialize,
  sources,
  without,
} from '../src/policy.ts';

const text =
  "default-src 'self'; script-src 'self' https://cdn.example 'unsafe-inline'; img-src 'self' data:";

test('reads directives and sources in order', () => {
  const policy = parsePolicy(text);
  assert.deepEqual(
    policy.directives.map(({ name }) => name),
    ['default-src', 'script-src', 'img-src'],
  );
  assert.equal(serialize(policy), text);
});

test('accepts the header name and line breaks', () => {
  const policy = parsePolicy("Content-Security-Policy: default-src 'self';\n  img-src data:\n");
  assert.equal(serialize(policy), "default-src 'self'; img-src data:");
});

test('refuses a report only policy', () => {
  assert.throws(
    () => parsePolicy("Content-Security-Policy-Report-Only: default-src 'none'"),
    /enforces nothing/,
  );
});

for (const [name, input, message] of [
  ['two policies', "default-src 'none', img-src 'self'", /more than one policy/],
  ['nothing', '  ; ;', /empty/],
  ['a control character', "default-src 'self'\u0007", /control/],
  ['an invisible character', "default-src\u202e 'self'", /invisible/],
  ['a bad directive name', "default src; $x 'self'", /not the name of a directive/],
  ['a policy that is too long', `img-src ${'a '.repeat(9000)}`, /longer than/],
] as const) {
  test(`refuses ${name}`, () => {
    assert.throws(
      () => parsePolicy(input),
      (error) => error instanceof PolicyError && message.test(error.message),
    );
  });
}

test('keeps the first of a directive that is named twice and says so', () => {
  const policy = parsePolicy("img-src 'self'; img-src *");
  assert.equal(serialize(policy), "img-src 'self'");
  assert.deepEqual(policy.repeated, ['img-src']);
});

test('lists the sources that can be taken out one by one', () => {
  const found = sources(
    parsePolicy(
      "script-src 'none' 'strict-dynamic' https://a.example 'nonce-abc'; sandbox allow-forms; report-uri /r; img-src a a",
    ),
  );
  assert.deepEqual(found.map(label), [
    'script-src https://a.example',
    "script-src 'nonce-abc'",
    'img-src a',
  ]);
});

test('a directive without sources says none, which is what it means', () => {
  const policy = parsePolicy("img-src data:; script-src 'self'");
  const smaller = without(policy, [{ directive: 'img-src', value: 'data:' }]);
  assert.equal(serialize(smaller), "img-src 'none'; script-src 'self'");
});

test('taking out the last nonce next to unsafe-inline would loosen the policy', () => {
  const policy = parsePolicy("script-src 'nonce-abc' 'unsafe-inline' https://a.example");
  assert.equal(loosens(policy, [{ directive: 'script-src', value: "'nonce-abc'" }]), true);
  assert.equal(
    loosens(policy, [
      { directive: 'script-src', value: "'nonce-abc'" },
      { directive: 'script-src', value: "'unsafe-inline'" },
    ]),
    false,
  );
  assert.equal(loosens(policy, [{ directive: 'script-src', value: 'https://a.example' }]), false);
});

test('leaves the places a policy reports to out of the test', () => {
  const policy = parsePolicy(
    "default-src 'self'; report-uri https://collector.example/r; report-to g",
  );
  const made = forTest(policy);
  assert.equal(made.text, "default-src 'self'");
  assert.deepEqual(made.left, ['report-uri', 'report-to']);
});

test('frame-ancestors and sandbox are never taken out, and only the sources of the others are', () => {
  const policy = parsePolicy(
    "default-src 'self'; frame-ancestors 'none' https://a.example; sandbox allow-scripts; img-src data:",
  );
  assert.deepEqual(sources(policy).map(label), ["default-src 'self'", 'img-src data:']);
});
