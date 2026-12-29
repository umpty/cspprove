import { appendFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { canaryPath, canaryPolicy, type Event } from './events.ts';
import { cleanAddress, pagePath } from './redact.ts';

interface Settings {
  site: string;
  policy: string | null;
  events: string;
  resolveFrom: string;
  canary: boolean;
  reportUri: string | null;
}

interface Frame {
  parentFrame(): unknown;
  page(): unknown;
}
interface Request {
  url(): string;
  allHeaders(): Promise<Record<string, string>>;
  redirectedFrom(): unknown;
  resourceType(): string;
  isNavigationRequest(): boolean;
  frame(): Frame;
}
interface Response {
  status(): number;
  headers(): Record<string, string>;
  body(): Promise<Buffer>;
}
interface Route {
  request(): Request;
  fetch(options: { maxRedirects: number }): Promise<Response>;
  fulfill(options: {
    status: number;
    headers: Record<string, string>;
    body: Buffer | string;
  }): Promise<void>;
  continue(): Promise<void>;
  fallback(): Promise<void>;
  abort(): Promise<void>;
}
type Handler = (route: Route, request?: unknown) => unknown;
interface Routing {
  route(match: unknown, handler: Handler, options?: unknown): Promise<void>;
}
interface Page extends Routing {
  evaluate(script: string): Promise<unknown>;
  goto(url: string, options?: unknown): Promise<unknown>;
  waitForURL(url: (address: URL) => boolean, options?: unknown): Promise<unknown>;
  on(name: 'worker' | 'framenavigated', listener: (value: unknown) => void): unknown;
}
interface Context extends Routing {
  pages(): Page[];
  on(name: 'page', listener: (page: Page) => void): unknown;
  on(name: 'response', listener: (response: unknown) => void): unknown;
  close(options?: unknown): Promise<void>;
  exposeBinding(name: string, handler: (source: unknown, data: unknown) => void): Promise<void>;
  addInitScript(script: string): Promise<void>;
}
interface Browser {
  newContext(options?: Record<string, unknown>): Promise<Context>;
  newPage(options?: Record<string, unknown>): Promise<Page & { context(): Context }>;
  close(options?: unknown): Promise<void>;
  contexts(): Context[];
}
interface BrowserType {
  name(): string;
  launch(options?: unknown): Promise<Browser>;
  launchPersistentContext(directory: string, options?: Record<string, unknown>): Promise<Context>;
  connect(...rest: unknown[]): Promise<unknown>;
  connectOverCDP(...rest: unknown[]): Promise<unknown>;
}
type Library = Record<'chromium' | 'firefox' | 'webkit', BrowserType>;

const inPage = `(() => {
  document.addEventListener('securitypolicyviolation', (event) => {
    try {
      window.__cspproveReport(JSON.stringify({
        document: event.documentURI,
        blocked: event.blockedURI,
        directive: event.effectiveDirective || event.violatedDirective,
        disposition: event.disposition,
        policy: event.originalPolicy,
      }));
    } catch {}
  }, true);
})()`;

const sharing = `(() => {
  for (const name of ['Worker', 'SharedWorker']) {
    const original = window[name];
    if (original) {
      window[name] = new Proxy(original, {
        construct(target, args, created) {
          try { window.__cspproveSeen('a ' + name + ' was started'); } catch {}
          return Reflect.construct(target, args, created);
        },
      });
    }
  }
})()`;

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function settings(): Settings | undefined {
  const path = process.env['CSPPROVE_HOOK'];
  if (path === undefined) {
    return undefined;
  }
  const data = object(JSON.parse(readFileSync(path, 'utf8')));
  if (
    typeof data?.['site'] !== 'string' ||
    typeof data['events'] !== 'string' ||
    typeof data['resolveFrom'] !== 'string' ||
    typeof data['canary'] !== 'boolean' ||
    (data['reportUri'] !== null && typeof data['reportUri'] !== 'string') ||
    (data['policy'] !== null && typeof data['policy'] !== 'string')
  ) {
    throw new TypeError('the settings of the hook are not valid');
  }
  return {
    site: data['site'],
    policy: data['policy'],
    events: data['events'],
    resolveFrom: data['resolveFrom'],
    canary: data['canary'],
    reportUri: data['reportUri'],
  };
}

function library(from: string): Library {
  const outer = createRequire(from);
  let found: unknown;
  try {
    found = outer('playwright-core');
  } catch {
    const test = createRequire(outer.resolve('@playwright/test'));
    found = createRequire(test.resolve('playwright'))('playwright-core');
  }
  const [chromium, firefox, webkit] = ['chromium', 'firefox', 'webkit'].map((name) =>
    typeof found === 'object' && found !== null ? Reflect.get(found, name) : undefined,
  );
  if (!isType(chromium) || !isType(firefox) || !isType(webkit)) {
    throw new TypeError('playwright-core does not have the three browsers');
  }
  return { chromium, firefox, webkit };
}

function isRequest(value: unknown): value is Request {
  return (
    typeof value === 'object' &&
    value !== null &&
    ['url', 'redirectedFrom', 'isNavigationRequest', 'frame'].every(
      (name) => typeof Reflect.get(value, name) === 'function',
    )
  );
}

function isType(value: unknown): value is BrowserType {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'launch') === 'function'
  );
}

function install(options: Settings): void {
  const write = (event: Event) => {
    appendFileSync(options.events, `${JSON.stringify(event)}\n`);
  };
  const visit = (event: Event) => {
    if (room('pages', '')) {
      write(event);
    }
  };
  const limits = { violations: 2000, pages: 20000 };
  const counted = { violations: new Set<string>(), pages: 0 };
  /** A hostile page can raise any number of events. Each refusal is written once, and the rest is said. */
  const room = (what: 'violations' | 'pages', key: string): boolean => {
    const full =
      what === 'pages'
        ? counted.pages >= limits.pages
        : counted.violations.size >= limits.violations;
    if (full) {
      if (!counted.violations.has(`overflow ${what}`)) {
        counted.violations.add(`overflow ${what}`);
        write({ t: 'overflow', time: Date.now(), what });
      }
      return false;
    }
    if (what === 'pages') {
      counted.pages += 1;
      return true;
    }
    if (counted.violations.has(key)) {
      return false;
    }
    counted.violations.add(key);
    return true;
  };
  const siteOrigin = new URL(options.site).origin;
  const policy = options.policy;
  const done = new WeakSet<Context>();
  write({ t: 'hook', time: Date.now() });

  async function flush(context: Context): Promise<void> {
    await Promise.all(
      context
        .pages()
        .map((page) =>
          Promise.race([
            page.evaluate('0').catch(() => undefined),
            new Promise((resolve) => setTimeout(resolve, 2000).unref()),
          ]),
        ),
    );
  }

  const answering = new WeakSet<Route>();
  const served = new WeakSet<object>();

  /** A tab that was opened has no frame to ask for: it is a page of its own. */
  function frameOf(request: Request): 'main' | 'frame' {
    try {
      return request.frame().parentFrame() === null ? 'main' : 'frame';
    } catch {
      return 'main';
    }
  }

  function refresh(request: Request, location: string): string {
    let target = location;
    try {
      target = new URL(location, request.url()).href;
    } catch {
      target = location;
    }
    const safe = target.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;');
    return `<!doctype html><meta http-equiv="refresh" content="0;url=${safe}">`;
  }

  const metaPolicy =
    /<meta\b[^>]*\bhttp-equiv\s*=\s*["']?content-security-policy(?:-report-only)?["']?[^>]*>/giu;
  const pending = new WeakMap<
    object,
    { target: string; done: Promise<void>; finish: () => void }
  >();

  function pageOf(request: Request): object | undefined {
    try {
      const page = request.frame().page();
      return typeof page === 'object' && page !== null ? page : undefined;
    } catch {
      return undefined;
    }
  }

  /** A page that was sent on by a page that sends it on: a script that asks for the address must wait for the last one. */
  function going(page: object, target: string): void {
    pending.get(page)?.finish();
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    pending.set(page, { target, done, finish });
  }

  function arrived(page: object, address: string): void {
    const waiting = pending.get(page);
    if (waiting !== undefined) {
      pending.delete(page);
      waiting.target = address;
      waiting.finish();
    }
  }

  async function settle(page: Page): Promise<void> {
    for (let hop = 0; hop < 20; hop += 1) {
      const waiting = pending.get(page);
      if (waiting === undefined) {
        return;
      }
      const { target } = waiting;
      await Promise.race([
        waiting.done,
        new Promise((resolve) => setTimeout(resolve, 30000).unref()),
      ]);
      await page
        .waitForURL((address) => address.href === target, { timeout: 10000 })
        .catch(() => undefined);
      if (pending.get(page) === waiting) {
        pending.delete(page);
        return;
      }
    }
  }

  /**
   * The script of a worker takes the policy of the answer that carries it. Firefox and WebKit say which
   * request is for a worker. Chromium does not, so there every script of the site gets the policy: on a
   * script that is not for a worker it does nothing.
   */
  async function forWorker(request: Request): Promise<boolean> {
    const type = request.resourceType();
    if (type !== 'script' && type !== 'other' && type !== 'xhr') {
      return false;
    }
    try {
      const destination = (await request.allHeaders())['sec-fetch-dest'];
      return destination === undefined
        ? type === 'script'
        : destination === 'worker' || destination === 'sharedworker';
    } catch {
      return false;
    }
  }

  async function answerWorker(route: Route, request: Request): Promise<void> {
    let response: Response;
    try {
      response = await route.fetch({ maxRedirects: 0 });
    } catch {
      await route.abort();
      return;
    }
    if (response.status() >= 300 && response.status() < 400) {
      unseen(
        `${pagePath(request.url())} is a script of the site that redirects: if a worker starts from it, it has no policy`,
      );
      await route.continue();
      return;
    }
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(response.headers())) {
      const lower = name.toLowerCase();
      if (
        !lower.startsWith('content-security-policy') &&
        !['content-encoding', 'content-length', 'transfer-encoding'].includes(lower)
      ) {
        headers[name] = value;
      }
    }
    if (policy !== null) {
      headers['content-security-policy'] = policy;
    }
    served.add(request);
    await route.fulfill({
      status: response.status(),
      headers,
      body: await response.body(),
    });
  }

  /** A page that went on while its answer was made is not a failure of the run. Anything else is said. */
  async function serve(route: Route): Promise<void> {
    try {
      await answer(route);
    } catch (error) {
      const message = error instanceof Error ? (error.message.split('\n')[0] ?? '') : '';
      if (!/disposed|closed|already handled|aborted|navigat|interrupted/iu.test(message)) {
        unseen(`a page could not be answered by the hook (${message.slice(0, 80)})`);
      }
      await route.abort().catch(() => undefined);
    }
  }

  async function answer(route: Route): Promise<void> {
    answering.add(route);
    const request = route.request();
    const address = new URL(request.url());
    if (options.canary && address.pathname === canaryPath) {
      served.add(request);
      await route.fulfill({
        status: 200,
        headers: {
          'content-type': 'text/html',
          'content-security-policy':
            options.reportUri === null
              ? canaryPolicy
              : `${canaryPolicy}; report-uri ${options.reportUri}`,
        },
        body: `<!doctype html><title>canary</title><script>document.title='ran'</script><img src="http://127.0.0.1:9/x.png">`,
      });
      return;
    }
    if (await forWorker(request)) {
      await answerWorker(route, request);
      return;
    }
    if (request.resourceType() !== 'document' && !request.isNavigationRequest()) {
      await route.fallback();
      return;
    }
    const frame = frameOf(request);
    const path = pagePath(request.url());
    const lost = (status: number | null) =>
      visit({
        t: 'page',
        time: Date.now(),
        path,
        frame,
        status,
        siteCsp: false,
        metaCsp: false,
        nonces: [],
      });
    let response: Response;
    try {
      response = await route.fetch({ maxRedirects: 0 });
    } catch {
      lost(null);
      await route.abort();
      return;
    }
    if (Number(response.headers()['content-length'] ?? 0) > 67_108_864) {
      lost(null);
      await route.abort();
      return;
    }
    const headers: Record<string, string> = {};
    let siteCsp = false;
    for (const [name, value] of Object.entries(response.headers())) {
      const lower = name.toLowerCase();
      if (lower === 'content-security-policy' || lower === 'content-security-policy-report-only') {
        siteCsp = true;
      } else if (!['content-encoding', 'content-length', 'transfer-encoding'].includes(lower)) {
        headers[name] = value;
      }
    }
    if (policy !== null) {
      headers['content-security-policy'] = policy;
    }
    const body = await response.body();
    const status = response.status();
    const where = headers['location'] ?? headers['Location'];
    const isHtml = /text\/html/iu.test(headers['content-type'] ?? '');
    const text = isHtml && body.length <= 16_777_216 ? body.toString('latin1') : '';
    let metaCsp = false;
    const cleaned = text.replace(metaPolicy, () => {
      metaCsp = true;
      return '';
    });
    if (isHtml && text === '' && body.length > 0) {
      unseen(`${path} is too large to take a policy in a meta element out of`);
    }
    const nonces = [...text.slice(0, 262144).matchAll(/\snonce\s*=\s*["']?([^"'\s>]+)/giu)]
      .slice(0, 50)
      .map((hit) => hit[1] ?? '');
    visit({ t: 'page', time: Date.now(), path, frame, status, siteCsp, metaCsp, nonces });
    served.add(request);
    const owner = frame === 'main' ? pageOf(request) : undefined;
    if (status >= 300 && status < 400 && where !== undefined) {
      if (status === 307 || status === 308) {
        unseen(
          `${path} answered ${status}: the request is made again as a GET after a page that sends the browser on`,
        );
      }
      const rest = Object.fromEntries(
        Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'location'),
      );
      if (owner !== undefined) {
        const target = new URL(where, request.url());
        if (target.origin === siteOrigin) {
          going(owner, target.href);
        }
      }
      await route.fulfill({
        status: 200,
        headers: { ...rest, 'content-type': 'text/html' },
        body: refresh(request, where),
      });
      return;
    }
    if (owner !== undefined) {
      arrived(owner, request.url());
    }
    await route.fulfill({ status, headers, body: metaCsp ? Buffer.from(cleaned, 'latin1') : body });
  }

  /**
   * A script that answers a page of the site by itself takes that page away from the hook, and
   * the page carries no policy. Routes that only mock other requests are none of our business.
   */
  function watch(target: Routing): void {
    const original = target.route.bind(target);
    target.route = (match, handler, routeOptions) =>
      original(
        match,
        (route, request) => {
          let page = false;
          try {
            const own = route.request();
            page = own.resourceType() === 'document' && new URL(own.url()).origin === siteOrigin;
          } catch {
            page = false;
          }
          if (page) {
            for (const name of ['fulfill', 'continue', 'abort'] as const) {
              const answer: (...rest: never[]) => Promise<void> = route[name].bind(route);
              route[name] = (...rest: never[]) => {
                if (!answering.has(route)) {
                  write({ t: 'unhooked', time: Date.now(), how: 'a route of the script' });
                }
                return answer(...rest);
              };
            }
          }
          return handler(route, request);
        },
        routeOptions,
      );
  }

  const said = new Set<string>();
  function unseen(what: string): void {
    if (!said.has(what)) {
      said.add(what);
      write({ t: 'unseen', time: Date.now(), what });
    }
  }

  /** Every page of the site that the browser got must be one that the hook answered. */
  async function applied(value: unknown): Promise<void> {
    if (policy === null || typeof value !== 'object' || value === null) {
      return;
    }
    const call = (name: string): unknown => {
      const method = Reflect.get(value, name);
      return typeof method === 'function' ? Reflect.apply(method, value, []) : undefined;
    };
    const request = call('request');
    if (!isRequest(request)) {
      return;
    }
    const url = String(call('url'));
    const status = Number(call('status'));
    if (
      new URL(url).origin !== siteOrigin ||
      (status >= 300 && status < 400) ||
      served.has(request)
    ) {
      return;
    }
    if (!request.isNavigationRequest()) {
      const headers: Record<string, string> = await request.allHeaders().catch(() => ({}));
      const destination = headers['sec-fetch-dest'];
      if (destination === 'object' || destination === 'embed') {
        visitUnapplied(pagePath(url), 'frame', `in ${destination} and not answered by the hook`);
      }
      return;
    }
    const reason = request.redirectedFrom()
      ? 'reached through a redirect'
      : 'not answered by the hook';
    visitUnapplied(pagePath(url), frameOf(request), reason);
  }

  function visitUnapplied(path: string, frame: 'main' | 'frame', reason: string): void {
    unseenKey(`${path} ${reason}`, () =>
      write({ t: 'unapplied', time: Date.now(), path, frame, reason }),
    );
  }

  function unseenKey(key: string, then: () => void): void {
    if (!said.has(key)) {
      said.add(key);
      then();
    }
  }

  /** What a page reports about a refusal. The page is not trusted: anything may arrive. */
  function record(data: unknown): void {
    const report = typeof data === 'string' ? object(JSON.parse(data)) : undefined;
    if (typeof report?.['document'] !== 'string' || typeof report['blocked'] !== 'string') {
      return;
    }
    const bare = /^(about|blob|data)(?::|$)/u.exec(report['document']);
    if (bare === null && new URL(report['document']).origin !== siteOrigin) {
      return;
    }
    const path = bare === null ? pagePath(report['document']) : `${bare[1]}:`;
    const blocked = /^[a-z][a-z0-9+.-]*:\/\//iu.test(report['blocked'])
      ? cleanAddress(report['blocked'])
      : report['blocked'].slice(0, 40);
    const directive = String(report['directive']).slice(0, 40);
    const disposition = String(report['disposition']).slice(0, 10);
    const mine = policy !== null;
    if (room('violations', [path, blocked, directive, disposition, mine].join('\n'))) {
      write({
        t: 'violation',
        time: Date.now(),
        path,
        blocked,
        directive,
        disposition,
        ours: mine,
      });
    }
  }

  async function instrument(context: Context, engine: string, overrides: string[]): Promise<void> {
    if (done.has(context)) {
      return;
    }
    done.add(context);
    await context.exposeBinding('__cspproveReport', (_, data) => {
      try {
        record(data);
      } catch {
        return;
      }
    });
    await context.addInitScript(inPage);
    if (engine === 'webkit') {
      await context.exposeBinding('__cspproveSeen', (_, what) => {
        unseen(`${String(what).slice(0, 60)}: webkit does not report what a worker refuses`);
      });
      await context.addInitScript(sharing);
    }
    await context.route((url: URL) => url.origin === siteOrigin, serve);
    watch(context);
    const look = (page: Page) => {
      watch(page);
      if (engine === 'webkit') {
        page.on('worker', () =>
          unseen('a worker was started: webkit does not report what a worker refuses'),
        );
      }
      if (typeof page.goto === 'function') {
        const goto = page.goto.bind(page);
        page.goto = async (url, given) => {
          const response = await goto(url, given);
          await settle(page);
          return response;
        };
      }
    };
    for (const page of context.pages()) {
      look(page);
    }
    context.on('page', look);
    context.on('response', (value) => {
      applied(value).catch(() => undefined);
    });
    const close = context.close.bind(context);
    context.close = async (closing?: unknown) => {
      await flush(context);
      return close(closing);
    };
    write({ t: 'context', time: Date.now(), engine, overrides });
  }

  /** The options of a context with the policy switched on, whatever the script asked for. */
  function enforce(
    given: Record<string, unknown> | undefined,
  ): [Record<string, unknown>, string[]] {
    const overrides = given?.['bypassCSP'] === true ? ['bypassCSP'] : [];
    return [{ ...given, bypassCSP: false, serviceWorkers: 'block' }, overrides];
  }

  /**
   * A page that the hook answers has no network address, so Chromium takes it for a public page and
   * refuses its requests to a site on this machine. Sound is off, as in every test run here.
   */
  function launching(engine: string, given: unknown): Record<string, unknown> {
    const base = object(given) ?? {};
    if (engine !== 'chromium') {
      return base;
    }
    const args = Array.isArray(base['args'])
      ? base['args'].filter((arg) => typeof arg === 'string')
      : [];
    const prefix = '--disable-features=';
    const own = args.find((arg) => arg.startsWith(prefix));
    const features = own === undefined ? '' : `${own.slice(prefix.length)},`;
    return {
      ...base,
      args: [
        ...args.filter((arg) => arg !== own),
        `${prefix}${features}LocalNetworkAccessChecks`,
        '--mute-audio',
      ],
    };
  }

  for (const type of Object.values(library(options.resolveFrom))) {
    const engine = type.name();
    const launch = type.launch.bind(type);
    type.launch = async (given?: unknown) => {
      const browser = await launch(launching(engine, given));
      const newContext = browser.newContext.bind(browser);
      const newPage = browser.newPage.bind(browser);
      const close = browser.close.bind(browser);
      browser.newContext = async (given) => {
        const [changed, overrides] = enforce(given);
        const context = await newContext(changed);
        await instrument(context, engine, overrides);
        return context;
      };
      browser.newPage = async (given) => {
        const [changed, overrides] = enforce(given);
        const page = await newPage(changed);
        await instrument(page.context(), engine, overrides);
        return page;
      };
      browser.close = async (closing?: unknown) => {
        await Promise.all(browser.contexts().map(flush));
        return close(closing);
      };
      return browser;
    };
    const persistent = type.launchPersistentContext.bind(type);
    type.launchPersistentContext = async (directory, given) => {
      const [changed, overrides] = enforce(given);
      const context = await persistent(directory, launching(engine, changed));
      await instrument(context, engine, overrides);
      return context;
    };
    for (const how of ['connect', 'connectOverCDP'] as const) {
      const original = type[how].bind(type);
      type[how] = (...rest: unknown[]) => {
        write({ t: 'unhooked', time: Date.now(), how });
        return original(...rest);
      };
    }
  }
}

const options = settings();
if (options !== undefined) {
  install(options);
}
