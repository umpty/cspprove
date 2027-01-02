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
const http = require('node:http');

/** One request that goes through the forwarding server, as the requests of a browser do. */
function through(address, options = {}) {
  const server = new URL(settings.proxy.server);
  const auth = 'Basic ' + Buffer.from('strict:' + settings.proxy.password).toString('base64');
  return new Promise((resolve) => {
    const request = http.request({ host: server.hostname, port: server.port, method: options.method ?? 'GET', path: address, headers: { host: new URL(address).host, 'proxy-authorization': auth } }, (answer) => {
      answer.resume();
      answer.on('end', resolve);
    });
    request.on('error', resolve);
    request.end(options.body);
  });
}

function tell(body) {
  return through(site + '/__cspprove/report', { method: 'POST', body: JSON.stringify({ 'csp-report': body }) });
}

const canaryRefusal = { 'document-uri': site + '/__cspprove/canary', 'blocked-uri': 'inline', 'effective-directive': 'script-src-elem', disposition: 'enforce' };

async function heard() {
  if (canary) {
    await through(site + '/__cspprove/canary');
    if (settings.policy !== null && mode !== 'noreports') await tell(canaryRefusal);
  }
}

function answer(path, given = {}) {
  const request = {
    redirectedFrom: () => null,
    resourceType: () => given.type ?? 'document',
    isNavigationRequest: () => given.navigation ?? (given.type ?? 'document') === 'document',
    frame: () => {
      if (given.popup) throw new Error('Frame for this navigation request is not available');
      return { parentFrame: () => (given.frame ? {} : null) };
    },
  };
  const headers = {
    'content-type': given.content ?? 'text/html',
    ...(given.unmarked ? {} : { 'x-cspprove': settings.mark + ';' + (given.flags ?? '') }),
    ...(settings.policy === null ? {} : { 'content-security-policy': given.policy ?? settings.policy }),
    ...(given.nonce ? { 'x-cspprove-nonces': given.nonce } : {}),
  };
  return { request: () => request, url: () => (path.includes(':') ? path : site + path), status: () => given.status ?? 200, headers: () => headers };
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
  driven.routes = context.routes.length;
  const respond = context.listeners.response;
  await heard();
  respond(answer('/shop?token=SECRETQ', { flags: 'sm', nonce: 'abc' }));
  respond(answer('/shop', { flags: 'sm', nonce: 'abc' }));
  respond(answer('/in-a-frame', { frame: true }));
  respond(answer('/popup', { popup: true }));
  respond(answer('/redir', { status: 302, unmarked: true }));
  respond(answer('/ask', { status: 407, unmarked: true }));
  respond(answer('/own-route', { unmarked: true }));
  respond(answer('/other-policy', { policy: "default-src *" }));
  respond(answer('/in-object', { type: 'other', navigation: false, unmarked: true }));
  respond(answer('/mock-worker.js', { type: 'other', navigation: false, unmarked: true, content: 'text/javascript' }));
  respond(answer('/__cspprove/report', { type: 'other', navigation: false, status: 204, policy: '', content: '' }));
  respond(answer('/mock-untyped', { type: 'script', navigation: false, unmarked: true, content: '' }));
  respond(answer('/mock-data', { type: 'fetch', navigation: false, unmarked: true, content: 'application/json' }));
  respond(answer('/mock.js', { type: 'script', navigation: false, unmarked: true, content: 'text/javascript' }));
  respond(answer('/a.png', { type: 'image', navigation: false, unmarked: true, content: 'image/png' }));
  respond(answer('http://elsewhere.example/page', { unmarked: true }));
  respond(answer('blob:' + site + '/uuid', { unmarked: true }));
  respond({ request: () => null, url: () => site + '/x', status: () => 200, headers: () => ({}) });
  const report_ = context.bindings.__cspproveReport;
  const send = (data) => report_({}, typeof data === 'string' ? data : JSON.stringify(data));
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
    for (let index = 0; index < 20100; index += 1) respond(answer('/p' + (index % 3)));
  }
  if (policy !== null && mode !== 'noreports') {
    await tell({ 'document-uri': site + '/written?x=1', 'blocked-uri': 'http://x.example/hidden.png?token=SECRETR', 'violated-directive': "img-src 'self'", disposition: 'enforce' });
  }
  const second = await browser.newPage({ bypassCSP: false });
  driven.second = second.context().options;
  const persistent = await playwright.firefox.launchPersistentContext('/tmp/profile', { locale: 'fr', ignoreHTTPSErrors: true });
  driven.persistent = persistent.options;
  await browser.newContext({ proxy: { server: 'http://mine.example:1' } });
  await browser.newContext({ clientCertificates: [] });
  await browser.newContext({ proxy: second.context().options.proxy });
  driven.again = playwright.state.contexts.at(-1).options;
  browser._instrumentation = { async runBeforeCreateBrowserContext(options) { if (!('ignoreHTTPSErrors' in options)) options.ignoreHTTPSErrors = true; } };
  const configured = await browser.newContext({});
  driven.configured = configured.options;
  await playwright.webkit.connect('ws://x');
  await playwright.webkit.connectOverCDP('http://x');
  await playwright.webkit.launch({ proxy: { server: 'http://mine.example:1' } });
  const fresh = { listeners: {}, on(name, listener) { this.listeners[name] = listener; }, async evaluate() { return 0; } };
  context.listeners.page(fresh);
  if (fresh.listeners.worker) fresh.listeners.worker({ url: () => 'blob:http://x/uuid' });
  if (mode !== 'noweb') {
    const engineTwo = await playwright.webkit.launch();
    const other = await engineTwo.newContext();
    const lookerWebkit = { listeners: {}, on(name, listener) { this.listeners[name] = listener; }, async evaluate() { return 0; } };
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
