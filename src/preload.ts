import { appendFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { canaryPath, type Event, markHeader, noncesHeader, reportPath } from './events.ts';
import { cleanAddress, pagePath } from './redact.ts';

interface Settings {
  site: string;
  policy: string | null;
  events: string;
  resolveFrom: string;
  /** The forwarding server that answers for the site in this run. */
  proxy: { server: string; password: string };
  mark: string;
  /** For a site on https: the certificate of the forwarding server, by the hash of its key. */
  spki: string | null;
}

interface Frame {
  parentFrame(): unknown;
  page(): unknown;
}
interface Request {
  redirectedFrom(): unknown;
  resourceType(): string;
  isNavigationRequest(): boolean;
  frame(): Frame;
}
interface Page {
  evaluate(script: string): Promise<unknown>;
  on(name: 'worker', listener: () => void): unknown;
}
interface Context {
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
  const proxy = object(data?.['proxy']);
  if (
    typeof data?.['site'] !== 'string' ||
    typeof data['events'] !== 'string' ||
    typeof data['resolveFrom'] !== 'string' ||
    typeof data['mark'] !== 'string' ||
    typeof proxy?.['server'] !== 'string' ||
    typeof proxy['password'] !== 'string' ||
    (data['spki'] !== null && typeof data['spki'] !== 'string') ||
    (data['policy'] !== null && typeof data['policy'] !== 'string')
  ) {
    throw new TypeError('the settings of the hook are not valid');
  }
  return {
    site: data['site'],
    policy: data['policy'],
    events: data['events'],
    resolveFrom: data['resolveFrom'],
    proxy: { server: proxy['server'], password: proxy['password'] },
    mark: data['mark'],
    spki: data['spki'],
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
    ['redirectedFrom', 'resourceType', 'isNavigationRequest', 'frame'].every(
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

  /** A tab that was opened has no frame to ask for: it is a page of its own. */
  function frameOf(request: Request): 'main' | 'frame' {
    try {
      return request.frame().parentFrame() === null ? 'main' : 'frame';
    } catch {
      return 'main';
    }
  }

  const said = new Set<string>();
  function unseen(what: string): void {
    if (!said.has(what)) {
      said.add(what);
      write({ t: 'unseen', time: Date.now(), what });
    }
  }

  /** Redirects carry no document, and 407 is the forwarding server asking for its password. */
  const empty = [301, 302, 303, 307, 308, 407];
  /**
   * What a page asks for as these is not run as a script of its own. Anything else may be: Chromium
   * and Firefox ask for the script of a worker as a script, whatever its answer says it is.
   */
  const data = [
    'image',
    'font',
    'stylesheet',
    'media',
    'fetch',
    'xhr',
    'eventsource',
    'manifest',
    'ping',
    'texttrack',
  ];

  /**
   * Every answer of the site that a browser got must show that it came through the forwarding server,
   * with the policy on it. What does not show it is taken as not having the policy.
   */
  function applied(value: unknown): void {
    if (typeof value !== 'object' || value === null) {
      return;
    }
    const call = (name: string): unknown => {
      const method = Reflect.get(value, name);
      return typeof method === 'function' ? Reflect.apply(method, value, []) : undefined;
    };
    const request = call('request');
    const url = String(call('url'));
    const status = Number(call('status'));
    const address = URL.parse(url);
    if (
      !isRequest(request) ||
      address === null ||
      !['http:', 'https:'].includes(address.protocol) ||
      address.origin !== siteOrigin ||
      address.pathname === canaryPath ||
      address.pathname === reportPath
    ) {
      return;
    }
    const navigation = request.isNavigationRequest();
    const headers = object(call('headers')) ?? {};
    const [mark, flags] = String(headers[markHeader] ?? '').split(';');
    const through =
      mark === options.mark && (policy === null || headers['content-security-policy'] === policy);
    const path = pagePath(url);
    if (navigation) {
      const nonces = String(headers[noncesHeader] ?? '')
        .split(' ')
        .filter((nonce) => nonce !== '');
      visit({
        t: 'page',
        time: Date.now(),
        path,
        frame: frameOf(request),
        status,
        siteCsp: through && flags?.includes('s') === true,
        metaCsp: through && flags?.includes('m') === true,
        nonces: through ? nonces : [],
      });
    }
    if (through || empty.includes(status) || policy === null) {
      return;
    }
    const type = String(headers['content-type'] ?? '');
    const runs =
      navigation || !data.includes(request.resourceType()) || /html|svg|xml|script/iu.test(type);
    if (runs) {
      visitUnapplied(
        path,
        navigation ? frameOf(request) : 'frame',
        'not answered through cspprove',
      );
    }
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
    const look = (page: Page) => {
      if (engine === 'webkit') {
        page.on('worker', () =>
          unseen('a worker was started: webkit does not report what a worker refuses'),
        );
      }
    };
    for (const page of context.pages()) {
      look(page);
    }
    context.on('page', look);
    context.on('response', applied);
    const close = context.close.bind(context);
    context.close = async (closing?: unknown) => {
      await flush(context);
      return close(closing);
    };
    write({ t: 'context', time: Date.now(), engine, overrides });
  }

  /**
   * What the test runner adds to a context from the config and from `test.use` only arrives inside
   * Playwright. It is asked for first, so that it is seen before it is overruled.
   */
  async function asked(
    owner: object,
    given: Record<string, unknown> | undefined,
  ): Promise<Record<string, unknown>> {
    const merged = { ...given };
    const runner: unknown = Reflect.get(owner, '_instrumentation');
    const add: unknown =
      typeof runner === 'object' && runner !== null
        ? Reflect.get(runner, 'runBeforeCreateBrowserContext')
        : undefined;
    if (typeof add === 'function') {
      await Reflect.apply(add, runner, [merged]);
    }
    return merged;
  }

  /**
   * The options of a context with the policy switched on, whatever the script asked for: the context
   * goes through the forwarding server of this run, which stands for the whole network of the site.
   */
  function enforce(
    given: Record<string, unknown> | undefined,
  ): [Record<string, unknown>, string[]] {
    const overrides = given?.['bypassCSP'] === true ? ['bypassCSP'] : [];
    const set = object(given?.['proxy'])?.['server'];
    if (given?.['proxy'] !== undefined && set !== options.proxy.server) {
      write({ t: 'unhooked', time: Date.now(), how: 'a proxy of its own' });
    }
    if (given?.['clientCertificates'] !== undefined) {
      write({ t: 'unhooked', time: Date.now(), how: 'client certificates' });
    }
    const lax =
      set === options.proxy.server
        ? object(given?.['proxy'])?.['username'] === 'lax'
        : given?.['ignoreHTTPSErrors'] === true;
    return [
      {
        ...given,
        bypassCSP: false,
        serviceWorkers: 'block',
        proxy: { ...options.proxy, username: lax ? 'lax' : 'strict' },
        ...(options.spki === null ? {} : { ignoreHTTPSErrors: true }),
      },
      overrides,
    ];
  }

  /**
   * Behind a forwarding server Chromium may take a page for a public one and refuse its requests to
   * a site on this machine. The certificate of the run is trusted by its key, which also covers the
   * scripts of workers. Sound is off, as in every test run here.
   */
  function launching(engine: string, given: unknown): Record<string, unknown> {
    const base = object(given) ?? {};
    if (base['proxy'] !== undefined) {
      write({ t: 'unhooked', time: Date.now(), how: 'a proxy of its own' });
    }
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
        ...(options.spki === null ? [] : [`--ignore-certificate-errors-spki-list=${options.spki}`]),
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
        const [changed, overrides] = enforce(await asked(browser, given));
        const context = await newContext(changed);
        await instrument(context, engine, overrides);
        return context;
      };
      browser.newPage = async (given) => {
        const [changed, overrides] = enforce(await asked(browser, given));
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
      const [changed, overrides] = enforce(await asked(type, given));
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
