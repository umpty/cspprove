import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from 'node:http';
import { createServer as createSecure } from 'node:https';
import { connect, type Socket } from 'node:net';
import { after, before, test } from 'node:test';
import { connect as secureConnect } from 'node:tls';
import { gzipSync } from 'node:zlib';
import { makeCertificate } from '../src/certificate.ts';
import { Forwarder, type Settings } from '../src/proxy.ts';

const certificate = makeCertificate();
const servers: Server[] = [];
const seen: IncomingHttpHeaders[] = [];
let site = '';
let secure = '';
let other = '';

const meta = '<meta http-equiv="Content-Security-Policy" content="img-src \'none\'">';

async function serve(server: Server): Promise<number> {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  return typeof address === 'object' && address !== null ? address.port : 0;
}

const handler: Parameters<typeof createServer>[1] = (request, response) => {
  seen.push(request.headers);
  const html = (headers: Record<string, string | string[]>, body: string | Buffer) => {
    response.writeHead(200, { 'content-type': 'text/html', ...headers }).end(body);
  };
  switch (request.url) {
    case '/page':
      return html(
        {
          'content-security-policy': "default-src 'none'",
          'content-security-policy-report-only': "img-src 'none'",
          'set-cookie': ['a=1', 'b=2'],
          'x-cspprove': 'forged',
        },
        `${meta}<script nonce="abc123"></script>`,
      );
    case '/packed':
      return html({ 'content-encoding': 'gzip' }, gzipSync(`${meta}<p>packed</p>`));
    case '/strange':
      return html({ 'content-encoding': 'unheard-of' }, 'bytes');
    case '/large':
      return html({}, `${meta}${'x'.repeat(17 * 1024 * 1024)}`);
    case '/moved':
      response.writeHead(307, { location: '/page' }).end();
      return;
    case '/data':
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      return;
    default:
      response.writeHead(404).end();
  }
};

before(async () => {
  const plain = createServer(handler);
  plain.on('upgrade', (_, socket) => {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: upgrade\r\n\r\n',
    );
    socket.on('data', (chunk) => socket.write(chunk));
    socket.on('error', () => socket.destroy());
  });
  site = `http://127.0.0.1:${await serve(plain)}`;
  secure = `https://127.0.0.1:${await serve(createSecure({ key: certificate.key, cert: certificate.cert }, handler))}`;
  other = `http://localhost:${await serve(createServer(handler))}`;
});

after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

interface Got {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

const basic = (settings: Settings, username = settings.username) =>
  `Basic ${Buffer.from(`${username}:${settings.password}`).toString('base64')}`;

async function forwarding(
  origin: string,
  more: { policy?: string | null; canary?: boolean } = {},
): Promise<[Forwarder, Settings]> {
  const forwarder = new Forwarder({
    site: origin,
    policy: more.policy === undefined ? "default-src 'self'" : more.policy,
    canary: more.canary ?? false,
    certificate: origin.startsWith('https:') ? certificate : undefined,
  });
  return [forwarder, await forwarder.start()];
}

function get(
  settings: Settings,
  address: string,
  given: { method?: string; body?: string; password?: boolean } = {},
): Promise<Got> {
  const server = new URL(settings.server);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        method: given.method ?? 'GET',
        path: address,
        headers: {
          host: new URL(address).host,
          ...(given.password === false ? {} : { 'proxy-authorization': basic(settings) }),
        },
        agent: false,
      },
      (answer) => {
        let body = '';
        answer.setEncoding('latin1');
        answer.on('data', (chunk: string) => {
          body += chunk;
        });
        answer.on('end', () =>
          resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body }),
        );
        answer.on('error', reject);
      },
    );
    request.on('error', reject);
    request.end(given.body);
  });
}

async function tunnel(
  settings: Settings,
  to: string,
  username?: string,
): Promise<[Socket, string]> {
  const server = new URL(settings.server);
  const socket = connect(Number(server.port), server.hostname);
  await once(socket, 'connect');
  socket.write(
    `CONNECT ${to} HTTP/1.1\r\nhost: ${to}\r\nproxy-authorization: ${basic(settings, username)}\r\n\r\n`,
  );
  const [first] = await once(socket, 'data');
  return [socket, String(first)];
}

function all(socket: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    socket.on('data', (chunk) => {
      text += String(chunk);
    });
    socket.on('close', () => resolve(text));
    socket.on('error', () => resolve(text));
  });
}

test('every answer of the site gets the policy in place of its own, and a meta policy is taken out', async () => {
  const [forwarder, settings] = await forwarding(site);
  const expected = `default-src 'self'; report-uri ${site}/__cspprove/report`;
  assert.equal(forwarder.expected, expected);
  const page = await get(settings, `${site}/page`);
  assert.equal(page.headers['content-security-policy'], expected);
  assert.equal(page.headers['content-security-policy-report-only'], undefined);
  assert.equal(page.headers['x-cspprove'], `${forwarder.mark};sm`);
  assert.equal(page.headers['x-cspprove-nonces'], 'abc123');
  assert.deepEqual(page.headers['set-cookie'], ['a=1', 'b=2']);
  assert.equal(page.body, '<script nonce="abc123"></script>');
  assert.equal(page.headers['content-length'], String(page.body.length));
  assert.equal(seen.at(-1)?.['proxy-authorization'], undefined);
  assert.equal(seen.at(-1)?.['accept-encoding'], 'identity');
  for (const path of ['/data', '/moved', '/none']) {
    const answer = await get(settings, `${site}${path}`);
    assert.equal(answer.headers['content-security-policy'], expected, path);
  }
  assert.equal((await get(settings, `${site}/moved`)).status, 307);
  await forwarder.stop();
});

test('a run without a policy takes out the policy of the site and adds none', async () => {
  const [forwarder, settings] = await forwarding(site, { policy: null });
  const page = await get(settings, `${site}/page`);
  assert.equal(forwarder.expected, null);
  assert.equal(page.headers['content-security-policy'], undefined);
  assert.ok(!page.body.includes('http-equiv'));
  await forwarder.stop();
});

test('another origin goes through as it is', async () => {
  const [forwarder, settings] = await forwarding(site);
  const page = await get(settings, `${other}/page`);
  assert.equal(page.headers['content-security-policy'], "default-src 'none'");
  assert.equal(page.headers['x-cspprove'], 'forged');
  assert.ok(page.body.includes('http-equiv'));
  const [socket, said] = await tunnel(settings, new URL(other).host);
  assert.match(said, /^HTTP\/1\.1 200/);
  const text = all(socket);
  socket.write('GET /data HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n');
  assert.match(await text, /application\/json/);
  await forwarder.stop();
});

test('only the browser of the run gets through', async () => {
  const [forwarder, settings] = await forwarding(site);
  assert.equal((await get(settings, `${site}/page`, { password: false })).status, 407);
  const [socket, said] = await tunnel({ ...settings, password: 'guess' }, new URL(site).host);
  assert.match(said, /^HTTP\/1\.1 407/);
  socket.destroy();
  await forwarder.stop();
});

test('packed pages are opened for the meta policy, and what cannot be is said', async () => {
  const [forwarder, settings] = await forwarding(site);
  const packed = await get(settings, `${site}/packed`);
  assert.equal(packed.body, '<p>packed</p>');
  assert.equal(packed.headers['content-encoding'], undefined);
  assert.equal((await get(settings, `${site}/strange`)).body, 'bytes');
  assert.equal((await get(settings, `${site}/large`)).body.length, 17 * 1024 * 1024 + meta.length);
  assert.deepEqual(forwarder.problems, [
    '/strange is packed in a way that a policy in a meta element cannot be taken out of',
    '/large is too large to take a policy in a meta element out of',
  ]);
  await forwarder.stop();
});

test('reports and the canary are answered here, and the site is not asked', async () => {
  const [forwarder, settings] = await forwarding(site, { canary: true });
  assert.equal(forwarder.canaryAsked, false);
  const asked = seen.length;
  const canary = await get(settings, `${site}/__cspprove/canary`);
  assert.match(
    String(canary.headers['content-security-policy']),
    /^default-src 'none'; report-uri/,
  );
  assert.equal(forwarder.canaryAsked, true);
  const report = (body: string) =>
    get(settings, `${site}/__cspprove/report`, { method: 'POST', body });
  const one = {
    'document-uri': `${site}/x?token=SECRET`,
    'blocked-uri': 'inline',
    'effective-directive': 'script-src',
  };
  assert.equal((await report(JSON.stringify({ 'csp-report': one }))).status, 204);
  await report('not a report');
  await report('x'.repeat(70000));
  assert.deepEqual(
    forwarder.reports.map(({ path, blocked }) => [path, blocked]),
    [['/x', 'inline']],
  );
  assert.equal(seen.length, asked);
  assert.equal(forwarder.overflow, false);
  for (let index = 0; index < 2000; index += 1) {
    await report(JSON.stringify({ 'csp-report': one }));
  }
  assert.equal(forwarder.overflow, true);
  await forwarder.stop();
});

for (const username of ['lax', 'strict']) {
  test(`https of the site is read and answered with the policy, a certificate that does not hold ${username === 'lax' ? 'passes' : 'does not pass'} as the context says`, async () => {
    const [forwarder, settings] = await forwarding(secure);
    const [socket, said] = await tunnel(settings, new URL(secure).host, username);
    assert.match(said, /^HTTP\/1\.1 200/);
    const inside = secureConnect({
      socket,
      ca: certificate.cert,
      checkServerIdentity: () => undefined,
    });
    const text = all(inside);
    inside.write(
      `GET /page HTTP/1.1\r\nhost: ${new URL(secure).host}\r\nconnection: close\r\n\r\n`,
    );
    const answer = await text;
    if (username === 'lax') {
      assert.ok(
        answer.includes(`content-security-policy: default-src 'self'; report-uri ${secure}/`),
      );
    } else {
      assert.equal(answer, '');
    }
    await forwarder.stop();
  });
}

test('a connection that stays open goes through, on its own and inside a tunnel', async () => {
  const [forwarder, settings] = await forwarding(site);
  const upgrade = `upgrade: websocket\r\nconnection: upgrade\r\nhost: ${new URL(site).host}\r\n`;
  const server = new URL(settings.server);
  const direct = connect(Number(server.port), server.hostname);
  await once(direct, 'connect');
  direct.write(
    `GET ${site}/socket HTTP/1.1\r\n${upgrade}proxy-authorization: ${basic(settings)}\r\n\r\n`,
  );
  assert.match(String((await once(direct, 'data'))[0]), /^HTTP\/1\.1 101/);
  direct.write('ping');
  assert.equal(String((await once(direct, 'data'))[0]), 'ping');
  direct.destroy();
  const [socket] = await tunnel(settings, new URL(site).host);
  socket.write(`GET /socket HTTP/1.1\r\n${upgrade}\r\n`);
  assert.match(String((await once(socket, 'data'))[0]), /^HTTP\/1\.1 101/);
  socket.destroy();
  await forwarder.stop();
});

test('a site that does not answer is a network error for the browser, not an answer', async () => {
  const [forwarder, settings] = await forwarding('http://127.0.0.1:9');
  await assert.rejects(get(settings, 'http://127.0.0.1:9/page'));
  await forwarder.stop();
});
