import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EngineError, type EngineRun, locate, runEngine } from './engine.ts';
import { checkSite, SiteError } from './guard.ts';
import { assess } from './lint.ts';
import { help, type Options, parse, readSmallFile, UsageError, usageLines } from './options.ts';
import {
  forTest,
  type Policy,
  PolicyError,
  parsePolicy,
  serialize,
  sources,
  without as taken,
} from './policy.ts';
import { firstLine, pagePath, plain, safeJson } from './redact.ts';
import {
  type Coverage,
  coverageFile,
  exitCode,
  json,
  outcomeOf,
  type Report,
  save,
  strengthLine,
  text,
} from './report.ts';
import { findBypass } from './scan.ts';
import { shrink } from './shrink.ts';
import { judge } from './verdict.ts';

interface Output {
  write(text: string): unknown;
  isTTY?: boolean;
}

export interface World {
  out: Output;
  err: Output;
  cleanup: Set<() => unknown>;
}

function version(): string {
  const { version: found } = createRequire(import.meta.url)('../package.json');
  return String(found);
}

function pageList(file: string, origin: string): string[] {
  const lines = readSmallFile(file, 1_048_576, 'the list of pages').split('\n');
  const paths: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    let url: URL;
    try {
      url = new URL(line, `${origin}/`);
    } catch (error) {
      throw new UsageError(`'${plain(line.slice(0, 60))}' in the list of pages is not a page`, {
        cause: error,
      });
    }
    if (url.origin !== origin) {
      throw new UsageError(
        `'${plain(line.slice(0, 60))}' in the list of pages is not on ${origin}`,
      );
    }
    const path = pagePath(url.href);
    if (!paths.includes(path)) {
      paths.push(path);
    }
  }
  if (paths.length > 5000) {
    throw new UsageError('the list of pages has more than 5000 pages');
  }
  return paths;
}

/** A nonce in the policy file stays the same, and a page that gives a new one at each load can never agree with it. */
function mismatch(policy: Policy, runs: EngineRun[]): string | undefined {
  const named = policy.directives
    .flatMap(({ sources: list }) => list)
    .map((source) => /^'nonce-(.+)'$/iu.exec(source)?.[1])
    .filter((value): value is string => value !== undefined);
  if (named.length === 0) {
    return undefined;
  }
  const carried = runs
    .flatMap((run) => run.events)
    .flatMap((event) => (event.t === 'page' ? event.nonces : []));
  return carried.some((value) => !named.includes(value))
    ? 'the policy names a nonce and the pages carry another one, new at each load: a policy file cannot say it, so no run can show that it holds'
    : undefined;
}

function coverageOf(
  listed: string[] | undefined,
  pages: Map<string, string[]>,
  ran: string[],
): Coverage {
  const visited = [...pages]
    .map(([path, engines]) => ({ path, engines }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const unvisited = (listed ?? [])
    .map((path) => ({
      path,
      engines: ran.filter((engine) => !(pages.get(path) ?? []).includes(engine)),
    }))
    .filter(({ engines }) => engines.length > 0);
  return { visited, unvisited, listed: listed !== undefined };
}

async function check(options: Options, world: World): Promise<number> {
  const policy = parsePolicy(readSmallFile(options.policy, 65536, 'the policy'));
  const strength = assess(policy);
  if (options.json) {
    world.out.write(
      `${safeJson({ version: 1, tool: 'cspprove', command: 'check', weak: strength.weak, solid: strength.solid, findings: strength.findings })}\n`,
    );
  } else {
    const lines = [strengthLine(strength)];
    for (const finding of strength.findings.filter(
      (entry) => options.verbose || entry.level !== 'low',
    )) {
      lines.push(`  ${finding.level}  ${finding.directive}  ${finding.text}`);
    }
    lines.push('this was read as text: no browser was used and no site was visited');
    world.out.write(`${lines.map((line) => plain(line)).join('\n')}\n`);
  }
  return options.strict && strength.weak ? 1 : 0;
}

async function prove(options: Options, world: World): Promise<number> {
  const { site: address, scripts: given } = options;
  if (address === undefined || given === undefined) {
    throw new UsageError('--site and --scripts are needed');
  }
  const site = await checkSite(address, options.allowHost, options.production);
  const scripts = resolve(given);
  try {
    statSync(scripts);
  } catch (error) {
    throw new UsageError(`the scripts ${plain(given.slice(0, 100))} cannot be read`, {
      cause: error,
    });
  }
  const config = options.config === undefined ? undefined : resolve(options.config);
  if (config !== undefined) {
    readSmallFile(config, 1_048_576, 'the config');
  }
  const out = resolve(options.out);
  if (existsSync(out) && !statSync(out).isDirectory()) {
    throw new UsageError(`--out ${plain(options.out.slice(0, 100))} exists and is not a folder`);
  }
  const policyText = readSmallFile(options.policy, 65536, 'the policy');
  const policy = parsePolicy(policyText);
  const candidates = sources(policy);
  const listed = options.pages === undefined ? undefined : pageList(options.pages, site.origin);
  locate(scripts);

  const directory = mkdtempSync(join(tmpdir(), 'cspprove-'));
  world.cleanup.add(() => rmSync(directory, { recursive: true, force: true }));
  const say = (line: string) => {
    if (!options.quiet && (options.verbose || world.err.isTTY === true)) {
      world.err.write(`${plain(line)}\n`);
    }
  };
  const test = forTest(policy);
  const common = {
    site: site.origin,
    scripts,
    config,
    directory,
    seconds: options.seconds,
    stopAtRefusal: false,
  };
  const without: EngineRun[] = [];
  const enforced: EngineRun[] = [];
  for (const engine of options.browsers) {
    say(`${engine} without the policy`);
    const before = await runEngine({ ...common, engine, policy: null, canary: false });
    without.push(before);
    if (before.problem !== undefined) {
      enforced.push({ ...before, scripts: [] });
      continue;
    }
    say(`${engine} with the policy`);
    enforced.push(await runEngine({ ...common, engine, policy: test.text, canary: true }));
  }
  const judgement = judge(without, enforced);
  const ran = judgement.counts
    .filter(({ with: counted }) => counted !== undefined)
    .map(({ engine }) => engine);
  const coverage = coverageOf(listed, judgement.pages, ran);
  const strength = assess(policy);
  let shrunk: Report['shrink'];
  if (policy.directives.some(({ name }) => name === 'sandbox')) {
    judgement.notProven.push('sandbox is in the policy: what it blocks is not seen');
  }
  if (
    policy.directives.some(({ name }) => name === 'frame-ancestors') &&
    judgement.framed.length > 0
  ) {
    judgement.notProven.push(
      `frame-ancestors is in the policy and ${judgement.framed.join(', ')} was framed: what it blocks is not seen`,
    );
  }
  const nonce = mismatch(policy, [...without, ...enforced]);
  let exit = exitCode(judgement, coverage, nonce !== undefined);
  if (options.command === 'shrink' && exit === 0 && ran.length > 0) {
    const holds = async (smallerText: string): Promise<boolean> => {
      for (const engine of ran) {
        const base = without.find((run) => run.engine === engine);
        for (let again = 0; again < options.repeat; again += 1) {
          say(`${engine} run ${again + 1} of ${options.repeat}`);
          const run = await runEngine({
            ...common,
            engine,
            policy: smallerText,
            canary: false,
            stopAtRefusal: true,
          });
          const compared = base === undefined ? undefined : judge([base], [run]);
          if (
            run.refusedEarly ||
            run.problem !== undefined ||
            compared === undefined ||
            compared.failures.length > 0 ||
            compared.refusals.length > 0 ||
            compared.notProven.length > 0 ||
            compared.counts[0]?.with === undefined
          ) {
            return false;
          }
        }
      }
      return true;
    };
    const result = await shrink(policy, candidates, async (smaller, removed) => {
      say(`taking out ${removed.length} of ${candidates.length}`);
      return holds(forTest(smaller).text);
    });
    const smallest = serialize(taken(policy, result.removed));
    shrunk = {
      ...result,
      policy: smallest,
      repeat: options.repeat,
      strength: assess(parsePolicy(smallest)),
    };
  }
  const outcome = outcomeOf(exit);
  const report: Report = {
    command: options.command === 'shrink' ? 'shrink' : 'run',
    version: version(),
    site: { origin: site.origin, kind: site.kind },
    policy: {
      file: plain(options.policy.split('/').at(-1) ?? options.policy),
      sources: candidates.length,
      left: test.left,
      strength,
    },
    judgement,
    coverage,
    shrink: shrunk,
    outcome,
    exit,
    nonce,
    notes: findBypass(scripts, config).map(
      (file) => `${file} asks for bypassCSP: it is switched off during the run`,
    ),
    directory: plain(options.out),
    verbose: options.verbose,
  };
  const rendered = text(report, options.quiet);
  const files: Record<string, string> = {
    'coverage.txt': coverageFile(report),
    'report.json': json(report),
  };
  if (shrunk !== undefined) {
    files['policy.min.txt'] = `${shrunk.policy}\n`;
  }
  save(out, files);
  if (options.json) {
    world.out.write(json(report));
  } else {
    world.out.write(rendered);
  }
  if (options.strict && strength.weak && exit === 0) {
    exit = 1;
  }
  return exit;
}

export async function run(args: string[], world: World): Promise<number> {
  let options: Options;
  try {
    options = parse(args);
  } catch (error) {
    if (error instanceof UsageError) {
      world.err.write(`cspprove: ${plain(error.message)}\n${usageLines}`);
      return 2;
    }
    throw error;
  }
  if (options.help) {
    world.out.write(help);
    return 0;
  }
  if (options.version) {
    world.out.write(`${version()}\n`);
    return 0;
  }
  try {
    return options.command === 'check' ? await check(options, world) : await prove(options, world);
  } catch (error) {
    if (error instanceof UsageError) {
      world.err.write(`cspprove: ${plain(error.message)}\n${usageLines}`);
      return 2;
    }
    if (error instanceof PolicyError || error instanceof SiteError) {
      world.err.write(`cspprove: ${plain(error.message)}\n`);
      return 2;
    }
    if (error instanceof EngineError) {
      world.err.write(`cspprove: ${plain(firstLine(error.message))}\n`);
      return 3;
    }
    world.err.write(`cspprove: ${plain(firstLine(String(error)))}\n`);
    return 3;
  } finally {
    await Promise.allSettled([...world.cleanup].map((clean) => clean()));
  }
}
