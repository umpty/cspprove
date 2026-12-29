import { createServer, type Server } from 'node:http';
import { cleanAddress, pagePath } from './redact.ts';

export interface Told {
  time: number;
  path: string;
  blocked: string;
  directive: string;
  disposition: string;
}

const limits = { body: 65536, kept: 2000 };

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

/**
 * The address that the browsers send their reports of refusals to: this machine only, so that
 * nothing leaves it. What a page does not tell, because it is rewritten or closes its ears, arrives here.
 */
export class Listener {
  readonly #server: Server;
  readonly #told = new Map<string, Told[]>();
  #port = 0;

  constructor() {
    this.#server = createServer((request, response) => {
      const id = /^\/r\/([a-z0-9-]+)$/u.exec(request.url ?? '')?.[1];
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
        response.writeHead(204).end();
        const told = id === undefined || over ? undefined : readReport(body, Date.now());
        const list = id === undefined ? undefined : this.#told.get(id);
        if (told !== undefined && list !== undefined && list.length < limits.kept) {
          list.push(told);
        }
      });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = this.#server.address();
    this.#port = typeof address === 'object' && address !== null ? address.port : 0;
  }

  /** The address for one run, and the place where what arrives for it is kept. */
  open(id: string): string {
    this.#told.set(id, []);
    return `http://127.0.0.1:${this.#port}/r/${id}`;
  }

  take(id: string): Told[] {
    const list = this.#told.get(id) ?? [];
    this.#told.delete(id);
    return list;
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }
}
