import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createSecure } from 'node:https';
import { makeCertificate } from '../src/certificate.ts';

export interface Ways {
  site: string;
  /** How often the other origin was asked for what only a page without the policy loads. */
  hits(way: string): number;
  forget(): void;
  close(): Promise<void>;
}

const page = (body: string, head = '') =>
  `<!doctype html><meta charset="utf-8"><title>way</title>${head}<body>${body}</body>`;

/**
 * One small site with a page for every way in which a document or a script comes in. Each page tries
 * to load one thing from another origin, which the policy refuses where it is there.
 */
export async function startWays(secure: boolean): Promise<Ways> {
  const certificate = secure ? makeCertificate() : undefined;
  const make = (handler: (request: IncomingMessage, response: ServerResponse) => void): Server =>
    certificate === undefined
      ? createServer(handler)
      : createSecure({ key: certificate.key, cert: certificate.cert }, handler);
  const asked = new Map<string, number>();
  let site = '';
  let far = '';

  const send = (response: ServerResponse, type: string, body: string) => {
    response.writeHead(200, { 'content-type': type }).end(body);
  };
  const html = (response: ServerResponse, body: string, head = '') =>
    send(response, 'text/html; charset=utf-8', page(body, head));
  const script = (response: ServerResponse, code: string) =>
    send(response, 'text/javascript', code);
  const moved = (response: ServerResponse, location: string) => {
    response.writeHead(302, { location }).end();
  };

  const picture = (way: string) => `<img src="${far}/hit/${way}" alt="">`;
  const fetching = (way: string) =>
    `fetch('${far}/hit/${way}', { mode: 'no-cors' }).catch(() => 0);`;
  const inline = (code: string) => `<script>${code}</script>`;

  const pages: Record<string, (way: string) => string> = {
    top: picture,
    frame: () => '<iframe src="/w/frame/inner"></iframe>',
    tab: () => '<a id="go" target="_blank" href="/w/tab/inner">open</a>',
    away: () =>
      `<a id="go" href="${far}/idp?to=${encodeURIComponent(`${site}/w/away/inner`)}">go</a>`,
    ahead: () =>
      `<script type="speculationrules">{"prerender":[{"source":"list","urls":["/w/ahead/inner"]}]}</script><a id="go" href="/w/ahead/inner">go</a>`,
    object: () => '<object data="/w/object/inner" type="text/html"></object>',
    embed: () => '<embed src="/w/embed/inner" type="text/html">',
    written: (way) =>
      inline(
        `const f = document.createElement('iframe'); document.body.append(f); const d = f.contentDocument; d.open(); d.write('${picture(way)}'); d.close();`,
      ),
    srcdoc: (way) => `<iframe srcdoc="${picture(way).replaceAll('"', "'")}"></iframe>`,
    blobframe: (way) =>
      inline(
        `const f = document.createElement('iframe'); f.src = URL.createObjectURL(new Blob(['${picture(way)}'], { type: 'text/html' })); document.body.append(f);`,
      ),
    worker: () => inline("new Worker('/w/worker/w.js')"),
    nested: () => inline("new Worker('/w/nested/outer.js')"),
    shared: () => inline("new SharedWorker('/w/shared/w.js')"),
    sharedmoved: () => inline("new SharedWorker('/w/sharedmoved/old.js')"),
    blobworker: (way) =>
      inline(
        `new Worker(URL.createObjectURL(new Blob([\`${fetching(way)}\`], { type: 'text/javascript' })))`,
      ),
    imported: () => inline("new Worker('/w/imported/w.js')"),
    module: () => '<script type="module">import(\'/w/module/w.js\')</script>',
    movedaway: () => '<script src="/w/movedaway/r.js"></script>',
    meta: picture,
    service: () => inline("navigator.serviceWorker?.register('/w/service/w.js').catch(() => 0)"),
  };

  const main = make((request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname;
    const [, , way = '', rest] = path.split('/');
    const body = pages[way];
    if (rest === undefined && way === 'redirect') {
      moved(response, '/w/redirect/inner');
    } else if (rest === undefined && way === 'meta') {
      html(
        response,
        picture(way),
        '<meta http-equiv="Content-Security-Policy" content="img-src *">',
      );
    } else if (rest === undefined && body !== undefined) {
      html(response, body(way));
    } else if (rest === 'inner') {
      html(response, picture(way));
    } else if (way === 'nested' && rest === 'outer.js') {
      script(response, "new Worker('/w/nested/w.js')");
    } else if (way === 'sharedmoved' && rest === 'old.js') {
      moved(response, '/w/sharedmoved/w.js');
    } else if (way === 'movedaway' && rest === 'r.js') {
      moved(response, `${far}/hit/movedaway`);
    } else if (way === 'imported' && rest === 'w.js') {
      script(response, `importScripts('${far}/hit/imported')`);
    } else if (way === 'service' && rest === 'w.js') {
      script(response, fetching(way));
    } else if (rest === 'w.js') {
      script(response, fetching(way));
    } else {
      response.writeHead(404).end();
    }
  });
  const other = make((request, response) => {
    const url = new URL(request.url ?? '/', 'http://x');
    const way = /^\/hit\/([a-z]+)/u.exec(url.pathname)?.[1];
    if (url.pathname === '/idp') {
      moved(response, url.searchParams.get('to') ?? '/');
    } else if (way === undefined) {
      response.writeHead(404).end();
    } else {
      asked.set(way, (asked.get(way) ?? 0) + 1);
      response.writeHead(200, {
        'content-type': way === 'imported' || way === 'movedaway' ? 'text/javascript' : 'image/gif',
        'access-control-allow-origin': '*',
        'cache-control': 'no-store',
        etag: createHash('sha256').update(way).digest('hex').slice(0, 8),
      });
      response.end();
    }
  });
  const listen = (server: Server) =>
    new Promise<number>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        resolve(typeof address === 'object' && address !== null ? address.port : 0);
      });
    });
  const scheme = secure ? 'https' : 'http';
  site = `${scheme}://127.0.0.1:${await listen(main)}`;
  far = `${scheme}://localhost:${await listen(other)}`;
  return {
    site,
    hits: (way) => asked.get(way) ?? 0,
    forget: () => asked.clear(),
    async close() {
      for (const server of [main, other]) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  };
}
