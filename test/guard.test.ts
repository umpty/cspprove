import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSite, isLoopback, SiteError } from '../src/guard.ts';

const nowhere = async (): Promise<string[]> => {
  throw new Error('no lookup was expected');
};
const elsewhere = async (): Promise<string[]> => ['203.0.113.7'];

test('a loopback address is local', async () => {
  assert.deepEqual(await checkSite('http://127.0.0.1:3000', [], false, nowhere), {
    origin: 'http://127.0.0.1:3000',
    host: '127.0.0.1',
    kind: 'local',
  });
  assert.equal((await checkSite('http://[::1]:3000', [], false, nowhere)).kind, 'local');
});

test('a name is judged by the address it resolves to', async () => {
  assert.equal(
    (await checkSite('http://localhost:3000', [], false, async () => ['127.0.0.1', '::1'])).kind,
    'local',
  );
  await assert.rejects(checkSite('http://localhost:3000', [], false, elsewhere), SiteError);
  await assert.rejects(
    checkSite('http://mixed.test', [], false, async () => ['127.0.0.1', '203.0.113.7']),
    SiteError,
  );
});

test('a site that is not local is refused, and the message says what to do', async () => {
  await assert.rejects(
    checkSite('https://staging.example.com', [], false, elsewhere),
    (error) =>
      error instanceof SiteError &&
      /--allow-host staging\.example\.com/.test(error.message) &&
      /--production/.test(error.message),
  );
});

test('a listed name is a test site', async () => {
  assert.equal(
    (await checkSite('https://Staging.example.com', ['staging.example.com'], false, elsewhere))
      .kind,
    'listed',
  );
  await assert.rejects(
    checkSite('https://other.example.com', ['staging.example.com'], false, elsewhere),
    SiteError,
  );
});

test('production is its own answer', async () => {
  assert.equal(
    (await checkSite('https://www.example.com', [], true, elsewhere)).kind,
    'production',
  );
});

test('a private address is not local', async () => {
  await assert.rejects(checkSite('http://10.0.0.5', [], false, nowhere), SiteError);
  await assert.rejects(checkSite('http://192.168.1.2', [], false, nowhere), SiteError);
});

for (const [name, address] of [
  ['a path', 'http://127.0.0.1/shop'],
  ['a query', 'http://127.0.0.1/?a=1'],
  ['a fragment', 'http://127.0.0.1/#x'],
  ['a password', 'http://user:secretvalue@127.0.0.1/'],
  ['another scheme', 'file:///etc/passwd'],
  ['no address', 'not an address'],
] as const) {
  test(`refuses ${name}`, async () => {
    await assert.rejects(
      checkSite(address, [], false, nowhere),
      (error) => error instanceof SiteError && !error.message.includes('secretvalue'),
    );
  });
}

test('a name that does not resolve is refused', async () => {
  await assert.rejects(
    checkSite('http://nothing.invalid', [], true, async () => {
      throw new Error('ENOTFOUND');
    }),
    /does not resolve/,
  );
});

test('knows loopback in its forms', () => {
  for (const address of ['127.0.0.1', '127.9.9.9', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isLoopback(address), true, address);
  }
  for (const address of ['128.0.0.1', '10.0.0.1', '::2', '2001:db8::1']) {
    assert.equal(isLoopback(address), false, address);
  }
});
