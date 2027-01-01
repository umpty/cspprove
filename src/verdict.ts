import type { EngineRun, Script } from './engine.ts';
import { canaryPath } from './events.ts';
import { cleanAddress } from './redact.ts';

export interface Refusal {
  directive: string;
  blocked: string;
  page: string;
  engines: string[];
  scripts: string[];
}

export interface Failure {
  script: string;
  engines: string[];
  reason: string;
}

export interface Counts {
  engine: string;
  without: { passed: number; total: number } | undefined;
  with: { passed: number; total: number } | undefined;
}

export interface Judgement {
  engines: string[];
  counts: Counts[];
  failures: Failure[];
  refusals: Refusal[];
  notProven: string[];
  pages: Map<string, string[]>;
  siteCsp: string[];
  metaCsp: string[];
  staticNonce: string[];
  notes: string[];
  holdsFor: { scripts: number; pages: number };
}

const failing = new Set(['failed', 'timedOut', 'interrupted']);

function byKey(scripts: Script[]): Map<string, Script> {
  return new Map(scripts.map((script) => [script.key, script]));
}

function owner(time: number, scripts: Script[]): Script | undefined {
  let found: Script | undefined;
  for (const script of scripts) {
    if (
      script.start <= time &&
      time <= script.end + 2000 &&
      (found === undefined || script.start > found.start)
    ) {
      found = script;
    }
  }
  return found;
}

function add<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key) ?? [];
  if (!list.includes(value)) {
    list.push(value);
  }
  map.set(key, list);
}

function push(list: string[], value: string): void {
  if (!list.includes(value)) {
    list.push(value);
  }
}

/** Compares the runs without the policy with the runs under it, browser by browser. */
export function judge(without: EngineRun[], enforced: EngineRun[]): Judgement {
  const result: Judgement = {
    engines: enforced.map((run) => run.engine),
    counts: [],
    failures: [],
    refusals: [],
    notProven: [],
    pages: new Map(),
    siteCsp: [],
    metaCsp: [],
    staticNonce: [],
    notes: [],
    holdsFor: { scripts: 0, pages: 0 },
  };
  const failures = new Map<string, Failure>();
  const refusals = new Map<string, Refusal>();
  const proven = new Set<string>();
  for (const run of enforced) {
    const before = without.find((candidate) => candidate.engine === run.engine);
    if (run.problem !== undefined || before === undefined || before.problem !== undefined) {
      result.counts.push({ engine: run.engine, without: undefined, with: undefined });
      result.notProven.push(
        `${run.engine} did not run: ${run.problem ?? before?.problem ?? 'no run without the policy'}`,
      );
      continue;
    }
    if (!run.events.some((event) => event.t === 'context')) {
      result.notProven.push(
        `${run.engine}: no script started a browser through Playwright, so no policy was applied`,
      );
      result.counts.push({ engine: run.engine, without: undefined, with: undefined });
      continue;
    }
    if (run.canary === 'failed') {
      result.notProven.push(
        run.bypassed
          ? `${run.engine} sent its requests for the site around cspprove, so no policy was applied there (WebKit on macOS does this for https on this machine)`
          : `${run.engine} did not enforce the canary policy, so nothing is proven there`,
      );
      result.counts.push({ engine: run.engine, without: undefined, with: undefined });
      continue;
    }
    if (run.reportsHeard === false) {
      push(
        result.notProven,
        `${run.engine}: the reports that the browser sends of a refusal did not arrive, so a refusal that a page hides is not seen`,
      );
    }
    const base = byKey(before.scripts);
    const now = byKey(run.scripts);
    const keys = new Set([...base.keys(), ...now.keys()]);
    let withoutPassed = 0;
    let withPassed = 0;
    const clean = new Set<string>();
    for (const key of keys) {
      const was = base.get(key);
      const is = now.get(key);
      const label = (is ?? was)?.label ?? key;
      if (was?.status === 'passed') {
        withoutPassed += 1;
      }
      if (is?.status === 'passed') {
        withPassed += 1;
      }
      const twin = was?.duplicate === true || is?.duplicate === true;
      if (twin) {
        push(
          result.notProven,
          `${label} in ${run.engine}: runs more than once under one name, and cannot be told apart`,
        );
      }
      if (was?.status === 'passed' && is?.status === 'passed') {
        if (!twin) {
          clean.add(key);
        }
      } else if (was?.status === 'passed' && is !== undefined && failing.has(is.status)) {
        const reasons = refusalsOf(run, is);
        const failure = failures.get(label) ?? { script: label, engines: [], reason: '' };
        failure.engines.push(run.engine);
        failure.reason ||= reasons.length > 0 ? reasons.join(', ') : is.error;
        failures.set(label, failure);
      } else {
        const why =
          was === undefined || is === undefined
            ? 'did not run in both runs'
            : was.status === 'passed'
              ? `skipped under the policy`
              : `${was.status} without the policy`;
        result.notProven.push(`${label} in ${run.engine}: ${why}`);
      }
    }
    result.counts.push({
      engine: run.engine,
      without: { passed: withoutPassed, total: base.size },
      with: { passed: withPassed, total: now.size },
    });
    for (const key of clean) {
      proven.add(key);
    }
    for (const event of run.events) {
      if (event.t === 'page') {
        add(result.pages, event.path, run.engine);
        if (event.siteCsp) {
          push(result.siteCsp, event.path);
        }
        if (event.metaCsp) {
          push(result.metaCsp, event.path);
        }
      } else if (
        event.t === 'violation' &&
        event.ours &&
        event.path !== canaryPath &&
        event.disposition === 'enforce'
      ) {
        const key = `${event.directive}\n${event.blocked}\n${event.path}`;
        const entry = refusals.get(key) ?? {
          directive: event.directive,
          blocked: event.blocked,
          page: event.path,
          engines: [],
          scripts: [],
        };
        if (!entry.engines.includes(run.engine)) {
          entry.engines.push(run.engine);
        }
        const script = owner(event.time, run.scripts)?.label;
        if (script !== undefined && !entry.scripts.includes(script)) {
          entry.scripts.push(script);
        }
        refusals.set(key, entry);
      } else if (event.t === 'context') {
        for (const name of event.overrides) {
          const note = 'a script asked for bypassCSP: it was switched off';
          if (name === 'bypassCSP' && !result.notes.includes(note)) {
            result.notes.push(note);
          }
        }
      } else if (event.t === 'unapplied') {
        push(
          result.notProven,
          `${run.engine}: ${event.path} was ${event.reason}, so it carries no policy`,
        );
      } else if (event.t === 'unseen') {
        push(result.notProven, `${run.engine}: ${event.what}`);
      } else if (event.t === 'overflow') {
        result.notProven.push(
          `${run.engine}: more ${event.what === 'pages' ? 'page loads' : 'different refusals'} than are kept in one process, the rest was not looked at`,
        );
      } else if (event.t === 'unhooked') {
        const own: Record<string, string> = {
          'a proxy of its own':
            'a script set a proxy of its own, which the run replaces, so the site is not reached as the script means it',
          'client certificates':
            'a script uses client certificates, which Playwright sends past the forwarding server, where no policy is applied',
        };
        const text =
          own[event.how] ??
          `a script used ${event.how}, a browser started elsewhere, where no policy was applied`;
        if (!result.notProven.includes(`${run.engine}: ${text}`)) {
          result.notProven.push(`${run.engine}: ${text}`);
        }
      }
    }
    const loads = new Map<string, string[][]>();
    for (const event of run.events) {
      if (event.t === 'page' && event.nonces.length > 0) {
        loads.set(event.path, [...(loads.get(event.path) ?? []), event.nonces]);
      }
    }
    for (const [path, list] of loads) {
      const [first, ...rest] = list;
      if (
        first !== undefined &&
        rest.some((other) => other.join() === first.join()) &&
        !result.staticNonce.includes(path)
      ) {
        result.staticNonce.push(path);
      }
    }
    if (![...run.events].some((event) => event.t === 'page')) {
      result.notProven.push(`${run.engine}: no page of the site was loaded`);
    }
  }
  result.failures = [...failures.values()];
  result.refusals = [...refusals.values()];
  result.holdsFor = { scripts: proven.size, pages: result.pages.size };
  return result;
}

function refusalsOf(run: EngineRun, script: Script): string[] {
  const found: string[] = [];
  for (const event of run.events) {
    if (
      event.t === 'violation' &&
      event.ours &&
      event.disposition === 'enforce' &&
      event.path !== canaryPath &&
      owner(event.time, run.scripts)?.key === script.key
    ) {
      const text = `${event.directive} refused ${event.blocked.includes('://') ? cleanAddress(event.blocked) : event.blocked}`;
      if (!found.includes(text)) {
        found.push(text);
      }
    }
  }
  return found.slice(0, 3);
}
