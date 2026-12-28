import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanAddress, firstLine, pagePath, plain, safeJson, scrub } from '../src/redact.ts';

test('writes out control and direction characters', () => {
  assert.equal(plain('a\u001b[31mb\u202ec\u0000'), 'a\\u001b[31mb\\u202ec\\u0000');
  assert.equal(plain('plain text, ünïcode'), 'plain text, ünïcode');
});

test('an address loses user, password, query and fragment', () => {
  assert.equal(
    cleanAddress('https://user:hunter2@cdn.example:8443/a/b.js?token=SECRET#frag'),
    'https://cdn.example:8443/a/b.js',
  );
});

test('a long mixed segment of a path is taken for an identifier', () => {
  assert.equal(pagePath('https://x.example/reset/ab12cd34ef56gh78ij90?x=1'), '/reset/:id');
  assert.equal(pagePath('https://x.example/checkout-confirmation'), '/checkout-confirmation');
});

test('data and blob addresses are shown as their scheme', () => {
  assert.equal(cleanAddress('data:image/png;base64,AAAA'), 'data:');
  assert.equal(cleanAddress('blob:https://x.example/uuid'), 'blob:');
});

test('free text loses cookies, tokens and queries', () => {
  const found = scrub(
    'Cookie: session=SECRETCOOKIE123\nGET https://x.example/p?token=SECRETTOKEN456 failed, password=hunter22 Authorization: Bearer abcdefgh12345678',
  );
  for (const secret of ['SECRETCOOKIE123', 'SECRETTOKEN456', 'hunter22', 'abcdefgh12345678']) {
    assert.ok(!found.includes(secret), `${secret} in ${found}`);
  }
  assert.match(found, /https:\/\/x\.example\/p/);
});

test('the first line of a message is cut with a mark', () => {
  assert.equal(firstLine('\n\u001b[31mError: broken\u001b[0m\nmore'), 'Error: broken');
  assert.equal(firstLine(`x${'y'.repeat(300)}`).length, 160);
  assert.ok(firstLine('y'.repeat(300)).endsWith('...'));
});

test('a JSON document keeps its line breaks and writes invisible characters as escapes that parse back', () => {
  const made = safeJson({ name: 'a\u202eb\u{e0001}c\nd', list: [1] });
  assert.ok(!made.includes('\u202e') && !made.includes('\u{e0001}'));
  assert.ok(made.includes('\n'));
  assert.deepEqual(JSON.parse(made), { name: 'a\u202eb\u{e0001}c\nd', list: [1] });
});
