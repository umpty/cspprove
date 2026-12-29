import { createServer, type Server } from 'node:http';

export type Site = {
  site: string;
  cdn: string;
  pay: string;
  rare: string;
  close: () => Promise<void>;
};

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const dataPng = `data:image/png;base64,${png.toString('base64')}`;

function listen(server: Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.listen(port, host, () => {
      const address = server.address();
      if (address !== null && typeof address === 'object') {
        resolve(address.port);
      } else {
        reject(new Error('no port'));
      }
    });
  });
}

/** The four servers of the site, on free ports, or on the ports from `first` up. */
export async function startSite(first = 0): Promise<Site> {
  const servers: Server[] = [];
  const origins = { site: '', cdn: '', pay: '', rare: '' };
  let nonceCounter = 0;
  let sometimes = 0;

  const page = (title: string, body: string, head = ''): string =>
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;

  const site = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const html = (body: string, headers: Record<string, string> = {}) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
      res.end(body);
    };
    switch (url.pathname) {
      case '/':
        return html(
          page(
            'home',
            `<h1 id="t">home</h1><img src="/pic.png" alt=""><img src="${dataPng}" alt="" id="d"><script src="/app.js"></script>`,
            '<link rel="stylesheet" href="/site.css">',
          ),
        );
      case '/shop':
        return html(
          page(
            'shop',
            `<h1 id="t">shop</h1><img src="${origins.cdn}/pic.png" alt=""><script src="${origins.cdn}/lib.js"></script><p id="font">f</p>`,
            `<link rel="stylesheet" href="/site.css"><style>@font-face{font-family:x;src:url(${origins.cdn}/f.woff2)}#font{font-family:x}</style>`,
          ),
        );
      case '/checkout':
        return html(
          page(
            'checkout',
            `<h1 id="t">checkout</h1><button id="pay">pay</button><script src="${origins.pay}/pay.js"></script>`,
          ),
        );
      case '/rare':
        return html(
          page('rare', `<h1 id="t">rare</h1><script src="${origins.rare}/rare.js"></script>`),
        );
      case '/silent':
        return html(
          page('silent', `<h1 id="t">silent</h1><img src="${origins.rare}/decor.png" alt="">`),
        );
      case '/inline':
        return html(
          page(
            'inline',
            `<h1 id="t">inline</h1><script>document.getElementById('t').dataset.ran='1'</script>`,
          ),
        );
      case '/onclick':
        return html(
          page(
            'onclick',
            `<h1 id="t">onclick</h1><button id="b" onclick="document.getElementById('t').dataset.clicked='1'">go</button>`,
          ),
        );
      case '/nonce-static':
        return html(
          page(
            'nonce',
            `<h1 id="t">nonce</h1><script nonce="fixed">document.getElementById('t').dataset.ran='1'</script>`,
          ),
        );
      case '/nonce-fresh': {
        nonceCounter += 1;
        return html(
          page(
            'nonce',
            `<h1 id="t">nonce</h1><script nonce="n${nonceCounter}">document.getElementById('t').dataset.ran='1'</script>`,
          ),
        );
      }
      case '/own-csp':
        return html(page('own', '<h1 id="t">own</h1><img src="/pic.png" alt="">'), {
          'content-security-policy': "default-src 'none'",
        });
      case '/meta-csp':
        return html(
          page(
            'meta',
            '<h1 id="t">meta</h1>',
            `<meta http-equiv="Content-Security-Policy" content="img-src 'none'">`,
          ),
        );
      case '/cookie':
        res.writeHead(200, {
          'content-type': 'text/html',
          'set-cookie': 'session=SECRETCOOKIE123; Path=/',
        });
        return res.end(
          page(
            'cookie',
            `<h1 id="t">cookie</h1><img src="${origins.rare}/decor.png?token=SECRETTOKEN456" alt="">`,
          ),
        );
      case '/redirect':
        res.writeHead(302, { location: '/shop' });
        return res.end();
      case '/sometimes': {
        sometimes += 1;
        const extra = sometimes % 3 === 0 ? `<script src="${origins.rare}/rare.js"></script>` : '';
        return html(page('sometimes', `<h1 id="t">sometimes</h1>${extra}`));
      }
      case '/form':
        return html(
          page(
            'form',
            `<h1 id="t">form</h1><form method="post" action="/login"><button id="go">go</button></form>`,
          ),
        );
      case '/in':
        return html(page('in', `<h1 id="t">in</h1><img src="${origins.rare}/in.png" alt="">`));
      case '/redirframe':
        return html(
          page('redirframe', `<h1 id="t">redirframe</h1><iframe title="f" src="/redir"></iframe>`),
        );
      case '/written':
        return html(
          page('written', `<h1 id="t">written</h1><script src="/js/written.js"></script>`),
        );
      case '/rewrite':
        return html(
          page('rewrite', `<h1 id="t">rewrite</h1><script src="/js/rewrite.js"></script>`),
        );
      case '/stops':
        return html(page('stops', `<h1 id="t">stops</h1><script src="/js/stops.js"></script>`));
      case '/shared':
        return html(page('shared', `<h1 id="t">shared</h1><script src="/js/shared.js"></script>`));
      case '/obj':
        return html(
          page(
            'obj',
            `<h1 id="t">obj</h1><object data="/landed" type="text/html" width="200" height="100"></object><embed src="/landed" type="text/html" width="200" height="100">`,
          ),
        );
      case '/embed2':
        return html(
          page('embed2', `<h1 id="t">embed2</h1><iframe title="f" src="/plain"></iframe>`),
        );
      case '/workerurl':
        return html(
          page('workerurl', `<h1 id="t">workerurl</h1><script src="/js/startworker.js"></script>`),
        );
      case '/js/startworker.js':
        res.writeHead(200, { 'content-type': 'text/javascript' });
        return res.end(`new Worker('/js/wscript.js');`);
      case '/js/wscript.js':
        res.writeHead(200, { 'content-type': 'text/javascript' });
        return res.end(`fetch('${origins.rare}/wscript.json').catch(() => 0);`);
      case '/js/written.js':
      case '/js/rewrite.js':
      case '/js/stops.js':
      case '/js/shared.js': {
        const code: Record<string, string> = {
          '/js/written.js': `const f = document.createElement('iframe'); document.body.append(f); const d = f.contentDocument; d.open(); d.write('<img src="${origins.rare}/written.png">'); d.close();`,
          '/js/rewrite.js': `addEventListener('load', () => { document.open(); document.write('<h1 id="t">rewrite</h1><img src="${origins.rare}/rewrite.png">'); document.close(); });`,
          '/js/stops.js': `addEventListener('securitypolicyviolation', (e) => e.stopImmediatePropagation(), true); new Image().src = '${origins.rare}/stops.png';`,
          '/js/shared.js': `new SharedWorker(URL.createObjectURL(new Blob(['fetch("${origins.rare}/shared.json").catch(() => 0)'], { type: 'text/javascript' })));`,
        };
        res.writeHead(200, { 'content-type': 'text/javascript' });
        return res.end(code[url.pathname] ?? '');
      }
      case '/login':
        res.writeHead(303, { location: '/in' });
        return res.end();
      case '/jsredir':
        return html(page('jsredir', `<h1 id="t">jsredir</h1><script src="/r.js"></script>`));
      case '/r.js':
        res.writeHead(302, { location: `${origins.rare}/bad.js` });
        return res.end();
      case '/dj':
        res.writeHead(302, { location: '/in', 'content-type': 'text/html; charset=utf-8' });
        return res.end();
      case '/ext':
        res.writeHead(302, { location: `${origins.rare}/idp` });
        return res.end();
      case '/ok':
        return html(page('ok', '<h1 id="t">ok</h1>'));
      case '/plain':
        return html(page('plain', '<h1 id="t">plain</h1>'));
      case '/redir':
        res.writeHead(302, { location: '/landed' });
        return res.end();
      case '/landed':
        return html(
          page('landed', `<h1 id="t">landed</h1><img src="${origins.rare}/landed.png" alt="">`),
        );
      case '/popup':
        return html(
          page('popup', `<h1 id="t">popup</h1><a id="a" target="_blank" href="/landed">open</a>`),
        );
      case '/ro':
        return html(page('ro', `<h1 id="t">ro</h1><img src="${origins.rare}/ro.png" alt="">`), {
          'content-security-policy-report-only': "default-src 'self'; img-src 'self'",
        });
      case '/srcdoc':
        return html(
          page(
            'srcdoc',
            `<h1 id="t">srcdoc</h1><iframe title="f" srcdoc="&lt;img src='${origins.rare}/srcdoc.png'&gt;"></iframe>`,
          ),
        );
      case '/bw':
        return html(
          page(
            'bw',
            `<h1 id="t">bw</h1><script>const url = URL.createObjectURL(new Blob(['fetch("${origins.rare}/w.json").catch(() => 0)'], { type: 'text/javascript' })); new Worker(url);</script>`,
          ),
        );
      case '/img':
        return html(page('img', `<h1 id="t">img</h1><img src="${origins.rare}/img.png" alt="">`));
      case '/flood':
        return html(
          page(
            'flood',
            `<h1 id="t">flood</h1><script>for (let i = 0; i < 3000; i++) { new Image().src = '${origins.rare}/f' + i + '.png'; }</script>`,
          ),
        );
      case '/frame':
        return html(
          page('frame', `<h1 id="t">frame</h1><iframe src="/silent" title="f"></iframe>`),
        );
      case '/app.js':
        res.writeHead(200, { 'content-type': 'text/javascript' });
        return res.end(`document.getElementById('t').dataset.app='1'`);
      case '/site.css':
        res.writeHead(200, { 'content-type': 'text/css' });
        return res.end('body{margin:0}');
      case '/pic.png':
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(png);
      default:
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('not found');
    }
  });

  const asset = (token: string) =>
    createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      const headers = { 'access-control-allow-origin': '*' };
      if (path === '/idp') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(
          `<!doctype html><title>idp</title><a id="back" href="${origins.site}/ok">back</a>`,
        );
      }
      if (path.endsWith('.js')) {
        res.writeHead(200, { ...headers, 'content-type': 'text/javascript' });
        return res.end(`document.getElementById('t').dataset.${token}='1'`);
      }
      if (path.endsWith('.png')) {
        res.writeHead(200, { ...headers, 'content-type': 'image/png' });
        return res.end(png);
      }
      if (path.endsWith('.woff2')) {
        res.writeHead(200, { ...headers, 'content-type': 'font/woff2' });
        return res.end(Buffer.alloc(8));
      }
      res.writeHead(404);
      return res.end();
    });

  const cdn = asset('cdn');
  const pay = asset('pay');
  const rare = asset('rare');
  servers.push(site, cdn, pay, rare);
  const [a, b, c, d] = await Promise.all([
    listen(site, '127.0.0.1', first),
    listen(cdn, '127.0.0.1', first === 0 ? 0 : first + 1),
    listen(pay, '127.0.0.1', first === 0 ? 0 : first + 2),
    listen(rare, '127.0.0.1', first === 0 ? 0 : first + 3),
  ]);
  origins.site = `http://127.0.0.1:${a}`;
  origins.cdn = `http://localhost:${b}`;
  origins.pay = `http://localhost:${c}`;
  origins.rare = `http://localhost:${d}`;
  return {
    ...origins,
    close: () =>
      Promise.all(
        servers.map(
          (s) =>
            new Promise<void>((r) => {
              s.closeAllConnections();
              s.close(() => r());
            }),
        ),
      ).then(() => undefined),
  };
}
