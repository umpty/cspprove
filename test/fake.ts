/** A Playwright that is a stand-in: enough of the library for the hook, and a runner that drives it. */
export const library = `
const state = { launches: [], contexts: [] };
function page(context) {
  return { routes: [], listeners: {}, evaluated: 0, context() { return context; }, on(name, listener) { this.listeners[name] = listener; }, async evaluate() { this.evaluated += 1; return 0; }, async route(match, handler) { this.routes.push({ match, handler }); } };
}
function context(options) {
  const made = {
    options, routes: [], bindings: {}, scripts: [], list: [], listeners: {}, closed: false,
    pages() { return this.list; },
    on(name, listener) { this.listeners[name] = listener; },
    async route(match, handler) { this.routes.push({ match, handler }); },
    async exposeBinding(name, handler) { this.bindings[name] = handler; },
    async addInitScript(script) { this.scripts.push(script); },
    async close() { this.closed = true; this.flushedBeforeClose = this.list.length > 0 && this.list.every((one) => one.evaluated > 0); },
    async unrouteAll() { this.routes = []; },
  };
  state.contexts.push(made);
  return made;
}
function type(name) {
  return {
    name() { return name; },
    async launch(options) {
      state.launches.push({ name, options });
      const browser = {
        list: [],
        async newContext(options) { const made = context(options); this.list.push(made); return made; },
        async newPage(options) { const made = context(options); this.list.push(made); const one = page(made); made.list.push(one); return one; },
        contexts() { return this.list; },
        async close() { this.closed = true; },
      };
      return browser;
    },
    async launchPersistentContext(directory, options) { return context(options); },
    async connect() { return 'connected'; },
    async connectOverCDP() { return 'cdp'; },
  };
}
module.exports = { chromium: type('chromium'), firefox: type('firefox'), webkit: type('webkit'), state };
`;

export const runner = `
const fs = require('node:fs');
const playwright = require('playwright-core');
const config = fs.readFileSync(process.argv[process.argv.indexOf('--config') + 1], 'utf8');
const report = /"report":"([^"]+)"/.exec(config)[1];
const canary = /"canary":"[^"]+"/.test(config);
const settings = JSON.parse(fs.readFileSync(process.env.CSPPROVE_HOOK, 'utf8'));
const site = settings.site;
const mode = process.env.STUB;

function route(options) {
  const calls = [];
  const request = {
    url: () => options.url,
    allHeaders: async () => (options.dest === 'none' ? {} : { 'sec-fetch-dest': options.dest ?? 'document' }),
    method: () => options.method ?? 'GET',
    resourceType: () => options.type ?? 'document',
    isNavigationRequest: () => (options.type ?? 'document') === 'document',
    redirectedFrom: () => options.from ?? null,
    frame: () => {
      if (options.popup) throw new Error('Frame for this navigation request is not available');
      return { parentFrame: () => (options.frame ? {} : null), page: () => options.page ?? null };
    },
  };
  return {
    calls,
    request() { return request; },
    async fetch() {
      if (options.fail) throw new Error('refused to connect');
      const response = options.response;
      return { status: () => response.status, headers: () => response.headers, body: async () => { if (options.bodyFails) throw new Error(options.bodyFails); return Buffer.from(response.body); } };
    },
    async fulfill(given) { if (options.noRedirect && given.status >= 300 && given.status < 400) throw new Error('Cannot fulfill with redirect status'); calls.push(['fulfill', given]); },
    async continue() { calls.push(['continue']); },
    async fallback() { calls.push(['fallback']); },
    async abort() { calls.push(['abort']); },
  };
}

function write(result = 'passed') {
  const path = require('node:path');
  const tests = [{ project: 'scripts', status: result, dir: /"scripts":"([^"]+)"/.exec(config)[1], name: 'one.spec.ts' }];
  if (canary) tests.push({ project: 'cspprove-canary', status: 'passed', dir: /"canary":"([^"]+)"/.exec(config)[1], name: 'canary.spec.mjs' });
  const specs = tests.map((test, index) => ({
    title: 'one',
    file: path.relative(path.dirname(process.argv[process.argv.indexOf('--config') + 1]), path.join(test.dir, test.name)),
    line: index + 1,
    tests: [{ projectName: test.project, status: 'expected', results: [{ status: test.status, startTime: new Date().toISOString(), duration: 5 }] }],
  }));
  fs.writeFileSync(report, JSON.stringify({ suites: [{ specs }] }));
}

async function drive() {
  const driven = {};
  const browser = await playwright.chromium.launch({ args: ['--disable-features=Existing', '--keep'] });
  driven.args = playwright.state.launches[0].options.args;
  const context = await browser.newContext({ bypassCSP: true, locale: 'nl' });
  driven.options = context.options;
  const serve = context.routes[0].handler;
  const html = '<html><meta http-equiv="Content-Security-Policy" content="img-src none"><script nonce="abc"></script></html>';
  const answer = { status: 200, headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'", 'content-length': '5', 'content-encoding': 'gzip', 'set-cookie': 'a=1' }, body: html };
  const pages = {
    shop: route({ url: site + '/shop?token=SECRETQ', response: answer }),
    again: route({ url: site + '/shop', response: answer }),
    frame: route({ url: site + '/in-a-frame', frame: true, response: { ...answer, headers: { 'content-type': 'text/html' } } }),
    broken: route({ url: site + '/broken', fail: true }),
    huge: route({ url: site + '/huge', response: { status: 200, headers: { 'content-length': '999999999', 'content-type': 'text/html' }, body: 'x' } }),
    picture: route({ url: site + '/a.png', type: 'image' }),
    canary: route({ url: site + '/__cspprove/canary', response: answer }),
  };
  for (const one of Object.values(pages)) await serve(one);
  const redirect = route({ url: site + '/redir', response: { status: 302, headers: { location: '/landed' }, body: '' } });
  const webkitRedirect = route({ url: site + '/redir2', noRedirect: true, response: { status: 302, headers: { location: '/landed' }, body: '' } });
  const watched = { listeners: {}, routes: [], waited: [], goto() { return new Promise((resolve) => { this.releaseGoto = resolve; }); }, async waitForURL(match) { this.waited.push(match(new URL(site + '/landed')) ? 'landed' : 'other'); }, async waitForLoadState() {}, on(name, listener) { this.listeners[name] = listener; }, async route() {}, async evaluate() { return 0; } };
  context.listeners.page(watched);
  const hop = route({ url: site + '/redir', page: watched, response: { status: 302, headers: { location: '/landed' }, body: '' } });
  const permanent = route({ url: site + '/redir3', response: { status: 307, headers: { location: '/landed' }, body: '' } });
  const posted = route({ url: site + '/login', method: 'POST', response: { status: 303, headers: { location: '/in' }, body: '' } });
  const popup = route({ url: site + '/popup', popup: true, response: { ...answer, headers: { 'content-type': 'text/html' } } });
  const worker = route({ url: site + '/js/worker.js', type: 'script', dest: 'worker', response: { status: 200, headers: { 'content-type': 'text/javascript', 'content-security-policy': "default-src 'none'" }, body: 'self.x = 1' } });
  const plainScript = route({ url: site + '/js/app.js', type: 'script', dest: 'script', response: answer });
  const scriptRedirect = route({ url: site + '/js/r.js', type: 'script', dest: 'none', response: { status: 302, headers: { location: 'http://other.example/bad.js' }, body: '' } });
  const emptyRedirect = route({ url: site + '/login2', response: { status: 302, headers: { location: '/in', 'content-type': 'text/html' }, body: '' } });
  const large = route({ url: site + '/big', response: { status: 200, headers: { 'content-type': 'text/html' }, body: 'x'.repeat(17 * 1024 * 1024) } });
  const objectish = route({ url: site + '/in-object', type: 'other', dest: 'object' });
  const abroad = { listeners: {}, routes: [], async goto() { return new Promise((resolve) => { this.releaseGoto = resolve; }); }, async waitForURL() { driven.waitedAbroad = true; }, async waitForLoadState() {}, on(name, listener) { this.listeners[name] = listener; }, async route() {}, async evaluate() { return 0; } };
  context.listeners.page(abroad);
  const leaving = route({ url: site + '/sso', page: abroad, response: { status: 302, headers: { location: 'http://idp.example/login' }, body: '' } });
  for (const one of [scriptRedirect, emptyRedirect, large]) await serve(one);
  pages.scriptRedirect = scriptRedirect;
  pages.emptyRedirect = emptyRedirect;
  const leave = abroad.goto();
  await serve(leaving);
  abroad.releaseGoto('response');
  driven.leftAtOnce = await Promise.race([leave.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 3000))]);
  const gone = route({ url: site + '/gone', bodyFails: 'apiResponse.body: Response has been disposed', response: answer });
  const odd = route({ url: site + '/odd', bodyFails: 'something odd', response: answer });
  await serve(gone);
  await serve(odd);
  pages.gone = gone;
  pages.odd = odd;
  for (const one of [redirect, webkitRedirect, posted, popup, permanent, worker, plainScript]) await serve(one);
  const chromiumWorker = route({ url: site + '/js/w2.js', type: 'script', dest: 'none', response: { status: 200, headers: { 'content-type': 'text/javascript' }, body: 'self.y = 1' } });
  await serve(chromiumWorker);
  pages.chromiumWorker = chromiumWorker;
  pages.worker = worker;
  pages.plainScript = plainScript;
  const going = watched.goto();
  await serve(hop);
  watched.releaseGoto('response');
  await new Promise((resolve) => setTimeout(resolve, 30));
  await serve(route({ url: site + '/landed', page: watched, response: answer }));
  await going;
  driven.waited = watched.waited;
  pages.redirect = redirect;
  pages.webkitRedirect = webkitRedirect;
  pages.posted = posted;
  pages.popup = popup;
  driven.calls = Object.fromEntries(Object.entries(pages).map(([name, one]) => [name, one.calls]));
  const answered = (one, status = 200) => ({ request: () => one.request(), url: () => one.request().url(), status: () => status });
  const respond = context.listeners.response;
  respond(answered(objectish));
  for (const name of ['shop', 'frame', 'popup']) respond(answered(pages[name]));
  respond(answered(pages.redirect, 302));
  const landed = route({ url: site + '/landed', from: pages.redirect.request(), response: answer });
  respond(answered(landed));
  respond(answered(route({ url: site + '/gone-by-unroute' })));
  respond(answered(route({ url: 'http://elsewhere.example/page' })));
  respond(answered(route({ url: site + '/a.png', type: 'image' })));
  const report = context.bindings.__cspproveReport;
  const send = (data) => report({}, typeof data === 'string' ? data : JSON.stringify(data));
  const policy = settings.policy;
  if (policy === null) {
    send({ document: site + '/shop', blocked: 'inline', directive: 'script-src-elem', disposition: 'enforce', policy: 'img-src none' });
  }
  if (canary) send({ document: site + '/__cspprove/canary', blocked: 'inline', directive: 'script-src-elem', disposition: 'enforce', policy: "default-src 'none'" });
  if (policy !== null) send({ document: site + '/shop?x=1', blocked: 'http://cdn.example/a.js?token=SECRETT', directive: 'script-src-elem', disposition: 'enforce', policy });
  if (policy !== null) send({ document: site + '/shop?x=2', blocked: 'http://cdn.example/a.js?token=SECRETT', directive: 'script-src-elem', disposition: 'enforce', policy });
  send({ document: site + '/shop', blocked: 'inline', directive: 'script-src-elem', disposition: 'enforce', policy: 'img-src none' });
  send({ document: 'http://third.example/page', blocked: 'inline', directive: 'script-src', disposition: 'enforce', policy });
  if (policy !== null) send({ document: 'about:srcdoc', blocked: 'eval', directive: 'script-src', disposition: 'enforce', policy });
  send({ document: 'about', blocked: 'http://x.example/s.png', directive: 'img-src', disposition: 'enforce', policy });
  send('not json');
  send({ document: 3 });
  if (mode === 'flood' && policy !== null) {
    for (let index = 0; index < 2100; index += 1) send({ document: site + '/flood', blocked: 'http://x.example/' + index, directive: 'img-src', disposition: 'enforce', policy });
    for (let index = 0; index < 20100; index += 1) await serve(route({ url: site + '/p' + (index % 3), response: { status: 200, headers: {}, body: '' } }));
  }
  const uri = /report-uri (\\S+)/.exec(settings.policy ?? '')?.[1];
  if (uri !== undefined && mode !== 'noreports') {
    const post = (body) => fetch(uri, { method: 'POST', headers: { 'content-type': 'application/csp-report' }, body: JSON.stringify({ 'csp-report': body }) });
    if (canary) await post({ 'document-uri': site + '/__cspprove/canary', 'blocked-uri': 'inline', 'effective-directive': 'script-src-elem', disposition: 'enforce' });
    await post({ 'document-uri': site + '/written?x=1', 'blocked-uri': 'http://x.example/hidden.png?token=SECRETR', 'violated-directive': "img-src 'self'", disposition: 'enforce' });
  }
  const second = await browser.newPage({ bypassCSP: false });
  const mock = route({ url: site + '/api.json', type: 'fetch' });
  const own = route({ url: site + '/mine' });
  const handlers = [];
  second.context().list.push(second);
  await second.route('**/*', async (given) => { handlers.push(given.request().resourceType()); if (given.request().resourceType() === 'document') await given.continue(); else await given.fallback(); });
  await second.routes[0].handler(mock);
  await second.routes[0].handler(own);
  driven.own = own.calls;
  const persistent = await playwright.firefox.launchPersistentContext('/tmp/profile', { locale: 'fr' });
  driven.persistent = persistent.options;
  await playwright.webkit.connect('ws://x');
  await playwright.webkit.connectOverCDP('http://x');
  const fresh = { listeners: {}, routes: [], on(name, listener) { this.listeners[name] = listener; }, async route() {}, async evaluate() { return 0; } };
  context.listeners.page(fresh);
  if (fresh.listeners.worker) fresh.listeners.worker({ url: () => 'blob:http://x/uuid' });
  if (mode === 'noweb') {
    driven.skipped = true;
  } else {
  const engineTwo = await playwright.webkit.launch();
  const other = await engineTwo.newContext();
  const lookerWebkit = { listeners: {}, routes: [], on(name, listener) { this.listeners[name] = listener; }, async route() {}, async evaluate() { return 0; } };
  other.listeners.page(lookerWebkit);
  lookerWebkit.listeners.worker({});
  await other.bindings.__cspproveSeen({}, 'a SharedWorker was started');
  }
  const pending = { evaluated: 0, async evaluate() { this.evaluated += 1; return 0; } };
  context.list.push(pending);
  await context.close();
  driven.flushedBeforeClose = pending.evaluated > 0;
  await browser.close();
  fs.writeFileSync(process.env.DRIVEN, JSON.stringify(driven));
}

async function heard() {
  const uri = /report-uri (\\S+)/.exec(settings.policy ?? '')?.[1];
  if (uri !== undefined && canary) {
    await fetch(uri, { method: 'POST', headers: { 'content-type': 'application/csp-report' }, body: JSON.stringify({ 'csp-report': { 'document-uri': site + '/__cspprove/canary', 'blocked-uri': 'inline', 'effective-directive': 'script-src-elem', disposition: 'enforce' } }) });
  }
}

async function shrinkable() {
  await heard();
  const line = (event) => fs.appendFileSync(settings.events, JSON.stringify({ time: Date.now(), ...event }) + '\\n');
  line({ t: 'context', engine: 'chromium', overrides: [] });
  line({ t: 'page', path: '/', frame: 'main', status: 200, siteCsp: false, metaCsp: false, nonces: [] });
  if (canary) line({ t: 'violation', path: '/__cspprove/canary', blocked: 'inline', directive: 'script-src-elem', disposition: 'enforce', ours: true });
  if (settings.policy !== null && !/img-src[^;]*data:/.test(settings.policy)) {
    line({ t: 'violation', path: '/', blocked: 'data:', directive: 'img-src', disposition: 'enforce', ours: true });
    await new Promise((resolve) => setTimeout(resolve, 60000));
  }
}

async function quiet() {
  await heard();
  const line = (event) => fs.appendFileSync(settings.events, JSON.stringify({ time: Date.now(), ...event }) + '\\n');
  line({ t: 'context', engine: 'chromium', overrides: [] });
  line({ t: 'page', path: '/', frame: 'main', status: 200, siteCsp: false, metaCsp: false, nonces: [] });
  if (canary) line({ t: 'violation', path: '/__cspprove/canary', blocked: 'inline', directive: 'script-src-elem', disposition: 'enforce', ours: true });
  const lacking = settings.policy !== null && !/img-src[^;]*data:/.test(settings.policy);
  write(lacking ? (mode === 'silentfail' ? 'failed' : 'skipped') : 'passed');
  process.exit(0);
}

(async () => {
  if (mode === 'silentfail' || mode === 'skipped') await quiet();
  if (mode === 'shrinkable') await shrinkable();
  if (mode === 'drive' || mode === 'flood' || mode === 'noreports' || mode === 'noweb') await drive();
  if (mode === 'sleep') await new Promise((resolve) => setTimeout(resolve, 60000));
  if (mode === 'big-events') fs.truncateSync(settings.events, 40 * 1024 * 1024);
  if (mode === 'not-installed') {
    fs.writeFileSync(report, JSON.stringify({ suites: [{ specs: [{ title: 'a', file: 'a.spec.ts', line: 1, tests: [{ projectName: 'scripts', status: 'unexpected', results: [{ status: 'failed', startTime: new Date().toISOString(), duration: 5, error: { message: "browserType.launch: Executable doesn't exist at /x" } }] }] }] }] }));
    process.exit(1);
  }
  if (mode === 'no-report') process.exit(0);
  if (mode === 'crash') { console.error('Error: something broke\\nsecond line password=hunter2secret'); process.exit(1); }
  if (mode !== 'sleep' && mode !== 'big-events') write();
  if (mode === 'big-events') write();
})();
`;
