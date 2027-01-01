import { randomBytes } from 'node:crypto';
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as netConnect, type Socket } from 'node:net';
import type { Duplex, Readable } from 'node:stream';
import { TLSSocket, connect as tlsConnect } from 'node:tls';
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from 'node:zlib';
import type { Certificate } from './certificate.ts';
import { canaryPath, canaryPolicy, markHeader, noncesHeader } from './events.ts';
import { cleanAddress, pagePath } from './redact.ts';

export interface Told {
  time: number;
  path: string;
  blocked: string;
  directive: string;
  disposition: string;
}

const limits = { body: 65536, kept: 2000, page: 16 * 1024 * 1024, headers: 65536 };

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** What a browser reports of a refusal, in its own words, as one record. */
export function readReport(body: string, time: number): Told | undefined {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  const report = object(object(value)?.['csp-report']);
  if (report === undefined) {
    return undefined;
  }
  const document = text(report['document-uri'] ?? report['documentURL']);
  const blocked = text(report['blocked-uri'] ?? report['blockedURL']);
  const directive = text(
    report['effective-directive'] ?? report['violated-directive'] ?? report['effectiveDirective'],
  )
    .split(/\s+/u)[0]
    ?.slice(0, 40);
  if (document === '' || directive === undefined || directive === '') {
    return undefined;
  }
  const bare = /^(about|blob|data)(?::|$)/u.exec(document);
  return {
    time,
    path: bare === null ? pagePath(document) : `${bare[1]}:`,
    blocked: /^[a-z][a-z0-9+.-]*:\/\//iu.test(blocked)
      ? cleanAddress(blocked)
      : blocked.slice(0, 40),
    directive,
    disposition: text(report['disposition']) === 'report' ? 'report' : 'enforce',
  };
}

export interface Settings {
  server: string;
  username: string;
  password: string;
}

export interface Plan {
  site: string;
  /** The value of the header to put on every answer of the site, without the address for reports. */
  policy: string | null;
  canary: boolean;
  /** Needed for a site on https, whose requests have to be read to be answered. */
  certificate: Certificate | undefined;
}

const reportPath = '/__cspprove/report';
const metaPolicy =
  /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?content-security-policy(?:-report-only)?["']?[^>]*>/giu;
const hopHeaders = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];
const decoders: Record<string, (data: Buffer, options: { maxOutputLength: number }) => Buffer> = {
  gzip: gunzipSync,
  'x-gzip': gunzipSync,
  deflate: inflateSync,
  br: brotliDecompressSync,
  zstd: zstdDecompressSync,
};

function without(headers: IncomingHttpHeaders, names: string[]): IncomingHttpHeaders {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !names.includes(name.toLowerCase())),
  );
}

interface Target {
  secure: boolean;
  host: string;
  port: number;
}

/** A name below localhost is this machine, as the browsers have it. */
function targetOf(url: URL): Target {
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  const name = url.hostname.replace(/^\[|\]$/gu, '');
  return {
    secure,
    host: name.endsWith('.localhost') ? 'localhost' : name,
    port: Number(url.port || (secure ? 443 : 80)),
  };
}

/**
 * Stands between one browser and the network, on this machine only. Every answer of the site gets the
 * policy here, whoever asked for it: a page, a frame, a worker of a worker, a page loaded ahead.
 * Everything else goes through as it is.
 */
export class Forwarder {
  readonly #plan: Plan;
  readonly #site: URL;
  readonly #password = randomBytes(18).toString('base64url');
  readonly #server: Server;
  readonly #inner: Server;
  readonly #sockets = new Set<Duplex>();
  readonly #secure = new WeakSet<object>();
  readonly #lax = new WeakMap<object, boolean>();
  readonly #told: Told[] = [];
  readonly #problems = new Set<string>();
  /** The value of the mark that says an answer came through here. */
  readonly mark = randomBytes(9).toString('base64url');
  #overflow = false;
  #canaryAsked = false;

  constructor(plan: Plan) {
    this.#plan = plan;
    this.#site = new URL(plan.site);
    this.#server = createServer({ maxHeaderSize: limits.headers }, (request, response) => {
      const lax = this.#allowed(request);
      const url = URL.parse(request.url ?? '');
      if (lax === undefined) {
        response
          .writeHead(407, { 'proxy-authenticate': 'Basic realm="cspprove"', 'content-length': 0 })
          .end();
      } else if (url?.protocol === 'http:') {
        this.#answer(request, response, url, lax);
      } else {
        response.writeHead(400, { 'content-length': 0 }).end();
      }
    });
    this.#inner = createServer({ maxHeaderSize: limits.headers }, (request, response) => {
      const url = this.#inside(request);
      if (url === undefined) {
        response.destroy();
      } else {
        this.#answer(request, response, url, this.#lax.get(request.socket) ?? false);
      }
    });
    this.#inner.on('upgrade', (request, socket, head) => {
      const url = this.#inside(request);
      if (url === undefined) {
        socket.destroy();
      } else {
        this.#upgrade(request, socket, head, url, this.#lax.get(socket) ?? false);
      }
    });
    this.#server.on('upgrade', (request, socket, head) => {
      const lax = this.#allowed(request);
      const url = URL.parse((request.url ?? '').replace(/^ws/u, 'http'));
      if (lax === undefined || url === null) {
        socket.destroy();
      } else {
        this.#upgrade(request, socket, head, url, lax);
      }
    });
    this.#server.on('connection', (socket) => this.#keep(socket));
    this.#server.on('connect', (request, socket, head) => this.#tunnel(request, socket, head));
  }

  async start(): Promise<Settings> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = this.#server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    return { server: `http://127.0.0.1:${port}`, username: 'strict', password: this.#password };
  }

  /** The header that every answer of the site carries, or nothing in a run without a policy. */
  get expected(): string | null {
    return this.#plan.policy === null
      ? null
      : `${this.#plan.policy}; report-uri ${this.#site.origin}${reportPath}`;
  }

  /** What the browsers reported so far. */
  get reports(): readonly Told[] {
    return this.#told;
  }

  get overflow(): boolean {
    return this.#overflow;
  }

  /** Things that could not be done to an answer. Each makes the run not proven. */
  get problems(): string[] {
    return [...this.#problems];
  }

  /** False after a run with a canary means that the browser went around this server. */
  get canaryAsked(): boolean {
    return this.#canaryAsked;
  }

  async stop(): Promise<void> {
    for (const socket of this.#sockets) {
      socket.destroy();
    }
    this.#server.closeAllConnections();
    this.#inner.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #keep(socket: Duplex): void {
    this.#sockets.add(socket);
    socket.once('close', () => this.#sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  }

  /** Only the browser of this run knows the password. The name says whether bad certificates pass. */
  #allowed(request: IncomingMessage): boolean | undefined {
    const given = /^Basic (.+)$/u.exec(request.headers['proxy-authorization'] ?? '')?.[1];
    const [name, password] = Buffer.from(given ?? '', 'base64')
      .toString()
      .split(':');
    return password === this.#password ? name === 'lax' : undefined;
  }

  /** The address of a request that came through a tunnel to the site. */
  #inside(request: IncomingMessage): URL | undefined {
    const scheme = this.#secure.has(request.socket) ? 'https:' : 'http:';
    const path = request.url ?? '';
    return path.startsWith('/')
      ? (URL.parse(`${scheme}//${request.headers.host ?? this.#site.host}${path}`) ?? undefined)
      : undefined;
  }

  #tunnel(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const lax = this.#allowed(request);
    if (lax === undefined) {
      socket.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nproxy-authenticate: Basic realm="cspprove"\r\ncontent-length: 0\r\n\r\n',
      );
      return;
    }
    const url = URL.parse(`http://${request.url ?? ''}`);
    if (url === null) {
      socket.destroy();
      return;
    }
    const target = targetOf(url);
    const site = targetOf(this.#site);
    const through = () => {
      const upstream = netConnect({ host: target.host, port: target.port }, () => {
        socket.write('HTTP/1.1 200 OK\r\n\r\n');
        this.#splice(socket, upstream, head);
      });
      this.#keep(upstream);
      upstream.on('error', () => socket.destroy());
    };
    if (target.host !== site.host || target.port !== site.port) {
      through();
      return;
    }
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    const first = (chunk: Buffer) => {
      socket.pause();
      socket.unshift(chunk);
      const encrypted = chunk[0] === 22;
      const certificate = this.#plan.certificate;
      if (encrypted && (this.#site.protocol !== 'https:' || certificate === undefined)) {
        socket.destroy();
        return;
      }
      if (encrypted && certificate !== undefined) {
        const secure = new TLSSocket(socket, {
          isServer: true,
          key: certificate.key,
          cert: certificate.cert,
        });
        this.#secure.add(secure);
        this.#lax.set(secure, lax);
        this.#keep(secure);
        this.#inner.emit('connection', secure);
      } else {
        this.#lax.set(socket, lax);
        this.#inner.emit('connection', socket);
        socket.resume();
      }
    };
    if (head.length > 0) {
      first(head);
    } else {
      socket.once('data', first);
    }
  }

  #splice(client: Duplex, upstream: Socket, head: Buffer): void {
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
    if (head.length > 0) {
      upstream.write(head);
    }
    upstream.pipe(client);
    client.pipe(upstream);
  }

  /** A connection that stays open, such as a WebSocket, carries no document: it goes through as it is. */
  #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer, url: URL, lax: boolean): void {
    const target = targetOf(url);
    const lines = [`${request.method} ${url.pathname}${url.search} HTTP/1.1`];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      const name = request.rawHeaders[index] ?? '';
      if (!/^proxy-/iu.test(name)) {
        lines.push(`${name}: ${request.rawHeaders[index + 1] ?? ''}`);
      }
    }
    const go = () => {
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      this.#splice(socket, upstream, head);
    };
    const upstream = target.secure
      ? tlsConnect({ host: target.host, port: target.port, rejectUnauthorized: !lax }, go)
      : netConnect({ host: target.host, port: target.port }, go);
    this.#keep(upstream);
    upstream.on('error', () => socket.destroy());
  }

  #report(request: IncomingMessage, response: ServerResponse): void {
    let body = '';
    let over = false;
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      if (body.length + chunk.length > limits.body) {
        over = true;
      } else {
        body += chunk;
      }
    });
    request.on('end', () => {
      response.writeHead(204, { [markHeader]: this.mark }).end();
      const told = over ? undefined : readReport(body, Date.now());
      if (told !== undefined) {
        if (this.#told.length < limits.kept) {
          this.#told.push(told);
        } else {
          this.#overflow = true;
        }
      }
    });
  }

  #canary(response: ServerResponse): void {
    this.#canaryAsked = true;
    const body = `<!doctype html><title>canary</title><script>document.title='ran'</script><img src="http://127.0.0.1:9/x.png">`;
    response
      .writeHead(200, {
        'content-type': 'text/html',
        'content-length': body.length,
        'content-security-policy': `${canaryPolicy}; report-uri ${this.#site.origin}${reportPath}`,
        [markHeader]: this.mark,
      })
      .end(body);
  }

  #answer(request: IncomingMessage, response: ServerResponse, url: URL, lax: boolean): void {
    const ours = url.origin === this.#site.origin;
    if (ours && url.pathname === reportPath && request.method === 'POST') {
      this.#report(request, response);
      return;
    }
    if (ours && this.#plan.canary && url.pathname === canaryPath) {
      this.#canary(response);
      return;
    }
    const target = targetOf(url);
    const headers = without(request.headers, hopHeaders);
    if (ours) {
      headers['accept-encoding'] = 'identity';
    }
    const send = target.secure ? httpsRequest : httpRequest;
    const upstream = send(
      {
        host: target.host,
        port: target.port,
        method: request.method,
        path: `${url.pathname}${url.search}`,
        headers,
        setHost: false,
        agent: false,
        rejectUnauthorized: !lax,
        maxHeaderSize: limits.headers,
      },
      (answer) => {
        answer.on('error', () => response.destroy());
        try {
          if (ours) {
            this.#enforce(answer, response, url);
          } else {
            this.#copy(answer, response, without(answer.headers, hopHeaders));
          }
        } catch {
          if (ours) {
            this.#problems.add(`${pagePath(url.href)} had headers that could not be handed on`);
          }
          answer.destroy();
          response.destroy();
        }
      },
    );
    upstream.on('socket', (socket) => this.#keep(socket));
    upstream.on('error', () => response.destroy());
    response.on('close', () => upstream.destroy());
    request.pipe(upstream);
  }

  #copy(
    answer: Readable & IncomingMessage,
    response: ServerResponse,
    headers: IncomingHttpHeaders,
  ) {
    response.writeHead(answer.statusCode ?? 502, headers);
    response.flushHeaders();
    answer.pipe(response);
  }

  /** Puts the policy on one answer of the site, in place of its own. */
  #enforce(answer: IncomingMessage, response: ServerResponse, url: URL): void {
    const headers = without(answer.headers, [
      ...hopHeaders,
      'content-security-policy',
      'content-security-policy-report-only',
      markHeader,
      noncesHeader,
    ]);
    const own =
      answer.headers['content-security-policy'] !== undefined ||
      answer.headers['content-security-policy-report-only'] !== undefined;
    const expected = this.expected;
    if (expected !== null) {
      headers['content-security-policy'] = expected;
    }
    const mark = (flags: string) => {
      headers[markHeader] = `${this.mark};${flags}`;
    };
    mark(own ? 's' : '');
    const type = answer.headers['content-type'] ?? '';
    if (!/text\/html|application\/xhtml\+xml/iu.test(type)) {
      this.#copy(answer, response, headers);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const take = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > limits.page) {
        this.#problems.add(
          `${pagePath(url.href)} is too large to take a policy in a meta element out of`,
        );
        answer.off('data', take);
        answer.off('end', finish);
        response.writeHead(answer.statusCode ?? 502, headers);
        response.write(Buffer.concat(chunks));
        answer.pipe(response);
      }
    };
    const finish = () => {
      let body = Buffer.concat(chunks);
      const coding = answer.headers['content-encoding']?.trim().toLowerCase();
      if (coding !== undefined && coding !== 'identity' && body.length > 0) {
        const decode = decoders[coding];
        try {
          if (decode === undefined) {
            throw new TypeError('unknown');
          }
          body = Buffer.from(decode(body, { maxOutputLength: limits.page }));
          delete headers['content-encoding'];
        } catch {
          this.#problems.add(
            `${pagePath(url.href)} is packed in a way that a policy in a meta element cannot be taken out of`,
          );
        }
      }
      const text = headers['content-encoding'] === undefined ? body.toString('latin1') : '';
      let meta = false;
      const cleaned = text.replace(metaPolicy, () => {
        meta = true;
        return '';
      });
      if (meta) {
        body = Buffer.from(cleaned, 'latin1');
      }
      mark(`${own ? 's' : ''}${meta ? 'm' : ''}`);
      const nonces = [...text.slice(0, 262144).matchAll(/\snonce\s*=\s*["']?([\w+/=-]{1,100})/giu)]
        .slice(0, 20)
        .map((hit) => hit[1]);
      if (nonces.length > 0) {
        headers[noncesHeader] = nonces.join(' ');
      }
      if (body.length > 0) {
        headers['content-length'] = String(body.length);
      }
      response.writeHead(answer.statusCode ?? 502, headers).end(body);
    };
    answer.on('data', take);
    answer.on('end', finish);
  }
}
