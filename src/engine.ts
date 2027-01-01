import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Certificate } from './certificate.ts';
import { canaryPath, type Event, readEvent } from './events.ts';
import { Forwarder, type Told } from './proxy.ts';
import { firstLine, plain } from './redact.ts';

export type Status = 'passed' | 'failed' | 'skipped' | 'timedOut' | 'interrupted';

export interface Script {
  key: string;
  label: string;
  status: Status;
  /** Another script of the same run has the same name. */
  duplicate: boolean;
  start: number;
  end: number;
  error: string;
}

export interface EngineRun {
  engine: string;
  problem: string | undefined;
  scripts: Script[];
  events: Event[];
  canary: 'passed' | 'failed' | 'none';
  /** The run was stopped at the first refusal, because the answer was known. */
  refusedEarly: boolean;
  /** The browser sent its report of the canary: false when it did not, nothing when there was no canary. */
  reportsHeard: boolean | undefined;
  /** The browser did not send its requests for the site through the forwarding server. */
  bypassed?: boolean;
}

export interface Plan {
  engine: string;
  site: string;
  policy: string | null;
  scripts: string;
  config: string | undefined;
  canary: boolean;
  directory: string;
  seconds: number;
  /** For a site on https, made once for all runs. */
  certificate: Certificate | undefined;
  /** Stop at the first thing the policy refuses. For runs that only ask whether anything is refused. */
  stopAtRefusal: boolean;
}

/** Everything a run keeps in memory is cut at this size. */
const reportLimit = 64 * 1024 * 1024;
const eventsLimit = 32 * 1024 * 1024;
export const running = new Set<ChildProcess>();

export class EngineError extends Error {}

/** Every process that was started by this one, at any depth, as far as the table of processes shows it. */
function below(root: number): number[] {
  const table = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 3000 });
  if (table.status !== 0) {
    return [];
  }
  const children = new Map<number, number[]>();
  for (const line of table.stdout.split('\n')) {
    const [pid, parent] = line.trim().split(/\s+/u).map(Number);
    if (
      pid !== undefined &&
      parent !== undefined &&
      Number.isInteger(pid) &&
      Number.isInteger(parent)
    ) {
      children.set(parent, [...(children.get(parent) ?? []), pid]);
    }
  }
  const found: number[] = [];
  const queue = [root];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const child of children.get(next) ?? []) {
      found.push(child);
      queue.push(child);
    }
  }
  return found;
}

/** Ends the runner and everything it started: the workers, and the browsers, which are a group of their own. */
export function stop(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) {
    return;
  }
  const all = below(pid);
  for (const target of [-pid, ...all.reverse(), pid]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {}
  }
}

const canarySpec = `import { test, expect } from '@playwright/test';
test('canary', async ({ page }) => {
  await page.goto(${JSON.stringify(canaryPath)});
  expect(await page.title()).toBe('canary');
});
`;

function wrapper(plan: Plan, canaryDirectory: string, report: string, output: string): string {
  const data = {
    config: plan.config === undefined ? null : pathToFileURL(plan.config).href,
    base: plan.config === undefined ? plan.scripts : dirname(plan.config),
    scripts: statSync(plan.scripts).isDirectory() ? plan.scripts : dirname(plan.scripts),
    match: statSync(plan.scripts).isDirectory()
      ? null
      : plan.scripts.slice(dirname(plan.scripts).length + 1),
    site: plan.site,
    engine: plan.engine,
    canary: plan.canary ? canaryDirectory : null,
    report,
    output,
  };
  return `import { isAbsolute, resolve } from 'node:path';
const data = ${JSON.stringify(data)};
const loaded = data.config === null ? {} : ((await import(data.config)).default ?? {});
const user = loaded.default !== undefined && typeof loaded.default === 'object' ? loaded.default : loaded;
const { projects, webServer, reporter, testDir, outputDir, testMatch, testIgnore, ...rest } = user;
const fromConfig = (path) => (typeof path !== 'string' || isAbsolute(path) ? path : resolve(data.base, path));
const setups = (value) => (Array.isArray(value) ? value.map(fromConfig) : fromConfig(value));
const use = {
  ...user.use,
  baseURL: data.site,
  bypassCSP: false,
  serviceWorkers: 'block',
  headless: true,
  browserName: data.engine,
  connectOptions: undefined,
};
const project = (name, dir, extra) => ({ name, testDir: dir, use: { ...use }, ...extra });
export default {
  ...rest,
  globalSetup: setups(rest.globalSetup),
  globalTeardown: setups(rest.globalTeardown),
  snapshotDir: fromConfig(rest.snapshotDir),
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: false,
  reporter: [['json', { outputFile: data.report }]],
  outputDir: data.output,
  projects: [
    project('scripts', data.scripts, {
      ...(data.match === null ? (testMatch === undefined ? {} : { testMatch }) : { testMatch: data.match }),
      ...(testIgnore === undefined ? {} : { testIgnore }),
    }),
    ...(data.canary === null ? [] : [project('cspprove-canary', data.canary, {})]),
  ],
};
`;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const statuses: Status[] = ['passed', 'failed', 'skipped', 'timedOut', 'interrupted'];

function status(value: unknown): Status | undefined {
  return statuses.find((known) => known === value);
}

export interface Found {
  project: string;
  script: Script;
}

/** The results in the JSON report of Playwright, whatever else is in it. */
export function collect(report: unknown, found: Found[], name: (file: string) => string): void {
  const before = found.length;
  const data = object(report);
  visit({ specs: data?.['specs'] }, [], found, name);
  for (const file of list(data?.['suites'])) {
    visit(object(file), [], found, name, true);
  }
  const seen = new Map<string, number>();
  for (const { project, script } of found.slice(before)) {
    seen.set(`${project}\n${script.key}`, (seen.get(`${project}\n${script.key}`) ?? 0) + 1);
  }
  const index = new Map<string, number>();
  for (const { project, script } of found.slice(before)) {
    const key = `${project}\n${script.key}`;
    if ((seen.get(key) ?? 0) > 1) {
      const nth = (index.get(key) ?? 0) + 1;
      index.set(key, nth);
      script.duplicate = true;
      script.key = `${script.key} #${nth}`;
    }
  }
}

function visit(
  suite: Record<string, unknown> | undefined,
  trail: string[],
  found: Found[],
  name: (file: string) => string,
  nested = false,
): void {
  for (const spec of list(suite?.['specs'])) {
    const entry = object(spec);
    const file = entry?.['file'];
    const line = entry?.['line'];
    const title = entry?.['title'];
    if (typeof file !== 'string' || typeof line !== 'number' || typeof title !== 'string') {
      continue;
    }
    for (const candidate of list(entry?.['tests'])) {
      const test = object(candidate);
      const project = test?.['projectName'];
      const results = list(test?.['results']).map(object);
      const last = results.at(-1);
      const start = Date.parse(String(results[0]?.['startTime']));
      const duration = results.reduce((sum, result) => sum + Number(result?.['duration'] ?? 0), 0);
      const outcome =
        status(last?.['status']) ?? (test?.['status'] === 'skipped' ? 'skipped' : undefined);
      if (typeof project !== 'string' || outcome === undefined) {
        continue;
      }
      const message = object(last?.['error'])?.['message'];
      found.push({
        project,
        script: {
          key: `${name(file)}:${line} ${[...trail, title].join(' > ')}`,
          label: `${name(file)}:${line}`,
          status: outcome,
          duplicate: false,
          start: Number.isNaN(start) ? 0 : start,
          end: Number.isNaN(start) ? 0 : start + duration,
          error: typeof message === 'string' ? firstLine(message) : '',
        },
      });
    }
  }
  for (const inner of list(suite?.['suites'])) {
    const child = object(inner);
    const title = child?.['title'];
    visit(
      child,
      nested && typeof title === 'string' ? [...trail, title] : trail,
      found,
      name,
      true,
    );
  }
}

function readLimited(path: string, limit: number): string | undefined {
  try {
    if (statSync(path).size > limit) {
      return undefined;
    }
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function hookUrl(): string {
  const own = import.meta.url;
  const name = own.endsWith('.ts') ? 'preload.ts' : 'preload.js';
  return new URL(name, own).href;
}

export function locate(scripts: string): string {
  const from = statSync(scripts).isDirectory() ? join(scripts, 'x.js') : scripts;
  try {
    return createRequire(from).resolve('@playwright/test/cli');
  } catch (error) {
    throw new EngineError(
      `@playwright/test is not installed for ${scripts}. Install it in the project of the scripts.`,
      { cause: error },
    );
  }
}

function tail(chunks: string[]): string {
  return chunks
    .join('')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .slice(0, 3)
    .map((line) => firstLine(line))
    .join(' | ');
}

/** What the browsers reported that the pages did not tell, as events like the others. */
function unheard(own: Event[], told: readonly Told[]): Event[] {
  return told
    .filter(
      (one) =>
        !own.some(
          (event) =>
            event.t === 'violation' && event.path === one.path && event.blocked === one.blocked,
        ),
    )
    .map((one) => ({
      t: 'violation' as const,
      time: one.time,
      path: one.path,
      blocked: one.blocked,
      directive: one.directive,
      disposition: one.disposition,
      ours: true,
    }));
}

/** Reads what the hook wrote since the last look, and says whether the policy refused something in it. */
function refusalSince(path: string, progress: { offset: number; carry: string }): boolean {
  let file: number;
  try {
    file = openSync(path, 'r');
  } catch {
    return false;
  }
  try {
    const buffer = Buffer.alloc(65536);
    const count = readSync(file, buffer, 0, buffer.length, progress.offset);
    progress.offset += count;
    const lines = (progress.carry + buffer.toString('utf8', 0, count)).split('\n');
    progress.carry = lines.pop() ?? '';
    return lines.some((line) => {
      const event = readEvent(line);
      return (
        event?.t === 'violation' &&
        event.ours &&
        event.disposition === 'enforce' &&
        event.path !== canaryPath
      );
    });
  } finally {
    closeSync(file);
  }
}

/** One run of the scripts in one browser, with the hook loaded, and what came out of it. */
export async function runEngine(plan: Plan): Promise<EngineRun> {
  const cli = locate(plan.scripts);
  const work = join(plan.directory, `${plan.engine}-${process.hrtime.bigint()}`);
  const canaryDirectory = join(work, 'canary');
  mkdirSync(canaryDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(join(canaryDirectory, 'canary.spec.mjs'), canarySpec);
  mkdirSync(join(canaryDirectory, 'node_modules'));
  symlinkSync(dirname(dirname(cli)), join(canaryDirectory, 'node_modules', '@playwright'), 'dir');
  const events = join(work, 'events.jsonl');
  const report = join(work, 'report.json');
  const hook = join(work, 'hook.json');
  const configPath = join(work, 'playwright.config.mjs');
  writeFileSync(events, '', { mode: 0o600 });
  const forwarder = new Forwarder({
    site: plan.site,
    policy: plan.policy,
    canary: plan.canary,
    certificate: plan.certificate,
  });
  const { server, password } = await forwarder.start();
  writeFileSync(
    hook,
    JSON.stringify({
      site: plan.site,
      policy: forwarder.expected,
      events,
      resolveFrom: statSync(plan.scripts).isDirectory() ? join(plan.scripts, 'x.js') : plan.scripts,
      proxy: { server, password },
      mark: forwarder.mark,
      spki: plan.certificate?.spki ?? null,
    }),
    { mode: 0o600 },
  );
  writeFileSync(configPath, wrapper(plan, canaryDirectory, report, join(work, 'output')));
  const options = [process.env['NODE_OPTIONS'], `--import=${hookUrl()}`].filter(Boolean).join(' ');
  const child = spawn(process.execPath, [cli, 'test', '--config', configPath], {
    cwd: plan.config === undefined ? dirname(resolve(plan.scripts)) : dirname(plan.config),
    env: {
      ...process.env,
      // A run that is stopped on purpose may be killed while it writes its coverage, and leave half a file.
      ...(plan.stopAtRefusal ? { NODE_V8_COVERAGE: undefined } : {}),
      CSPPROVE_HOOK: hook,
      NODE_OPTIONS: options,
      FORCE_COLOR: '0',
      NO_COLOR: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  running.add(child);
  const output: string[] = [];
  let size = 0;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      if (size < 16384) {
        output.push(chunk);
        size += chunk.length;
      }
    });
  }
  const timer = setTimeout(() => stop(child), plan.seconds * 1000);
  let early = false;
  const progress = { offset: 0, carry: '' };
  const watcher = plan.stopAtRefusal
    ? setInterval(() => {
        const told = forwarder.reports.some(
          (one) => one.path !== canaryPath && one.disposition === 'enforce',
        );
        if (!early && (told || refusalSince(events, progress))) {
          early = true;
          stop(child);
        }
      }, 200)
    : undefined;

  const [code, signal] = await new Promise<[number | null, string | null]>((done) => {
    child.on('error', () => done([null, 'error']));
    child.on('close', (status, name) => done([status, name]));
  });
  clearTimeout(timer);
  clearInterval(watcher);
  running.delete(child);
  await forwarder.stop();

  const text = readLimited(report, reportLimit);
  let parsed: unknown;
  try {
    parsed = text === undefined ? undefined : JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const found: Found[] = [];
  const root = statSync(plan.scripts).isDirectory() ? plan.scripts : dirname(plan.scripts);
  collect(parsed, found, (file) => plain(relative(resolve(root), resolve(work, file))));
  const kept = readLimited(events, eventsLimit);
  const lines = (kept ?? '').split('\n');
  const own = lines.map(readEvent).filter((event): event is Event => event !== undefined);
  const told = forwarder.reports;
  const time = Date.now();
  const seen: Event[] = [
    ...own,
    ...unheard(own, told),
    ...forwarder.problems.map((what) => ({ t: 'unseen' as const, time, what })),
    ...(forwarder.overflow ? [{ t: 'overflow' as const, time, what: 'violations' as const }] : []),
  ];
  const reportsHeard = plan.canary ? told.some((one) => one.path === canaryPath) : undefined;
  const base = {
    engine: plan.engine,
    events: seen,
    refusedEarly: early,
    reportsHeard,
    bypassed: plan.canary && !forwarder.canaryAsked,
  };
  if (early) {
    return { ...base, problem: undefined, scripts: [], canary: 'none' };
  }
  if (signal === 'SIGKILL') {
    return {
      ...base,
      problem: `ran longer than ${plan.seconds} seconds and was stopped`,
      scripts: [],
      canary: 'none',
    };
  }
  const scripts = found.filter((entry) => entry.project === 'scripts').map((entry) => entry.script);
  const canaryResult = found.find((entry) => entry.project === 'cspprove-canary')?.script;
  if (kept === undefined) {
    return {
      ...base,
      problem: 'the events of the run are too large to read',
      scripts,
      canary: 'none',
    };
  }
  if (parsed === undefined) {
    return {
      ...base,
      problem: tail(output) || `Playwright wrote no report (exit ${code ?? signal})`,
      scripts,
      canary: 'none',
    };
  }
  const unavailable = found.find((entry) =>
    /Executable doesn't exist|playwright install|missing dependencies/iu.test(entry.script.error),
  );
  if (
    unavailable !== undefined ||
    (parsed === undefined && code !== 0) ||
    (scripts.length === 0 && code !== 0)
  ) {
    const reason =
      unavailable === undefined
        ? tail(output) || `exit ${code ?? signal}`
        : `${plan.engine} is not installed: run npx playwright install ${plan.engine}`;
    return { ...base, problem: reason, scripts, canary: 'none' };
  }
  let canary: EngineRun['canary'] = 'none';
  if (plan.canary) {
    const blocked = seen.some(
      (event) =>
        event.t === 'violation' &&
        event.ours &&
        event.path === canaryPath &&
        event.disposition === 'enforce',
    );
    canary = canaryResult?.status === 'passed' && blocked ? 'passed' : 'failed';
  }
  return { ...base, problem: undefined, scripts, canary };
}
