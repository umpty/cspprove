import { chmodSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Strength } from './lint.ts';
import { plain, safeJson } from './redact.ts';
import type { Shrunk } from './shrink.ts';
import type { Judgement } from './verdict.ts';

export type Outcome = 'holds' | 'fails' | 'not proven' | 'cannot be proven';
export type Exit = 0 | 1 | 3 | 4;

export interface Coverage {
  visited: { path: string; engines: string[] }[];
  unvisited: { path: string; engines: string[] }[];
  listed: boolean;
}

export interface Report {
  command: 'run' | 'shrink';
  version: string;
  site: { origin: string; kind: string };
  policy: { file: string; sources: number; left: string[]; strength: Strength };
  judgement: Judgement;
  coverage: Coverage;
  shrink: (Shrunk & { policy: string; repeat: number; strength: Strength }) | undefined;
  outcome: Outcome;
  exit: Exit;
  notes: string[];
  /** The policy names a nonce that the pages do not carry: no run can prove it. */
  nonce: string | undefined;
  directory: string;
  verbose: boolean;
}

const shown = 50;

/** A long list is cut in the text, and says how much is left. The JSON and the files have all of it. */
function cut<T>(list: T[], line: (item: T) => string): string[] {
  const lines = list.slice(0, shown).map(line);
  return list.length > shown
    ? [...lines, `  and ${list.length - shown} more, all of them in report.json`]
    : lines;
}

const names = (list: string[]): string => list.join(', ');
const some = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

export function exitCode(judgement: Judgement, coverage: Coverage, cannot = false): Exit {
  if (cannot) {
    return 4;
  }
  if (judgement.failures.length > 0 || judgement.refusals.length > 0) {
    return 1;
  }
  return judgement.notProven.length > 0 ||
    coverage.unvisited.length > 0 ||
    judgement.holdsFor.scripts === 0
    ? 3
    : 0;
}

export function outcomeOf(exit: Exit): Outcome {
  if (exit === 4) {
    return 'cannot be proven';
  }
  return exit === 0 ? 'holds' : exit === 1 ? 'fails' : 'not proven';
}

export function strengthLine(strength: Strength): string {
  if (strength.weak) {
    return 'the policy is weak';
  }
  return strength.solid ? 'no known way around the policy was found' : 'the policy has gaps';
}

function unseen(report: Report): string[] {
  const { coverage, judgement } = report;
  const lines = [...judgement.notProven];
  if (coverage.unvisited.length > 0) {
    lines.push(
      `${some(coverage.unvisited.length, 'page')} in your list that no script visits (coverage.txt)`,
    );
  }
  return lines;
}

function limits(report: Report): string[] {
  const lines = [
    'service workers are blocked, so none was tested',
    'worker scripts and pages of other sites carry their own policy and were not changed',
  ];
  if (!report.coverage.listed) {
    lines.unshift(
      'pages that no script visits are not known: give --pages with the pages of the site',
    );
  }
  return lines;
}

/** The text for people. */
export function text(report: Report, brief = false): string {
  const { judgement, coverage } = report;
  const out: string[] = [];
  const loud = (...lines: string[]) => {
    if (!brief) {
      out.push(...lines);
    }
  };
  loud(`site     ${report.site.origin} (${report.site.kind})`);
  loud(`policy   ${report.policy.file}, ${some(report.policy.sources, 'source')}`);
  for (const name of report.policy.left) {
    loud(`         ${name} is left out of the test, so nothing is reported to your collector`);
  }
  if (judgement.siteCsp.length > 0) {
    loud(
      `the policy of the site was taken out first on ${some(judgement.siteCsp.length, 'page')}: ${names(judgement.siteCsp)}`,
    );
  }
  if (judgement.metaCsp.length > 0) {
    loud(
      `a policy in a meta element was taken out first on ${some(judgement.metaCsp.length, 'page')}: ${names(judgement.metaCsp)}`,
    );
  }
  loud('');
  const width = Math.max(...judgement.counts.map(({ engine }) => engine.length), 0);
  for (const row of judgement.counts) {
    const was =
      row.without === undefined
        ? 'did not run'
        : `${row.without.passed} of ${row.without.total} pass`;
    const is =
      row.with === undefined ? 'did not run' : `${row.with.passed} of ${row.with.total} pass`;
    loud(`${row.engine.padEnd(width)}  without policy ${was}   with policy ${is}`);
  }
  if (judgement.failures.length > 0) {
    out.push('', 'fails under the policy');
    out.push(
      ...cut(
        judgement.failures,
        (failure) => `  ${failure.script}  ${names(failure.engines)}  ${failure.reason}`,
      ),
    );
  }
  const failed = new Set(judgement.failures.map(({ script }) => script));
  const quiet = judgement.refusals.filter(
    (refusal) =>
      refusal.scripts.length === 0 || refusal.scripts.some((script) => !failed.has(script)),
  );
  if (quiet.length > 0) {
    out.push('', 'refused by the policy, also where the scripts pass');
    out.push(
      ...cut(quiet, (refusal) => {
        const by = refusal.scripts.length > 0 ? `  seen by ${names(refusal.scripts)}` : '';
        return `  ${refusal.directive} ${refusal.blocked}  on ${refusal.page}  ${names(refusal.engines)}${by}`;
      }),
    );
  }
  if (judgement.staticNonce.length > 0) {
    out.push('', `the nonce is the same in two loads of ${names(judgement.staticNonce)}`);
  }
  for (const note of [...judgement.notes, ...report.notes]) {
    out.push('', note);
  }
  loud('', `pages the scripts visited: ${coverage.visited.length}  (coverage.txt)`);
  const shown = report.policy.strength.findings.filter(
    (finding) => report.verbose || finding.level !== 'low',
  );
  loud(strengthLine(report.policy.strength));
  for (const finding of shown) {
    loud(`  ${finding.level}  ${finding.directive}  ${finding.text}`);
  }
  const nothing = unseen(report);
  if (nothing.length > 0) {
    out.push('', 'not proven');
    for (const line of nothing) {
      out.push(`  ${line}`);
    }
  }
  loud('', 'not covered');
  for (const line of limits(report)) {
    loud(`  ${line}`);
  }
  if (report.shrink !== undefined) {
    const { removed, needed, kept, tries } = report.shrink;
    const total = removed.length + needed.length + kept.length;
    out.push('', 'shrink');
    out.push(
      removed.length === 0
        ? `none of ${some(total, 'source')} can be left out`
        : `${removed.length} of ${some(total, 'source')} are never needed: ${names(removed.map((source) => `${source.directive} ${source.value}`))}`,
    );
    if (needed.length > 0) {
      out.push(`needed: ${names(needed.map((source) => `${source.directive} ${source.value}`))}`);
    }
    if (kept.length > 0) {
      out.push(
        `kept, because taking it out would switch 'unsafe-inline' on: ${names(kept.map((source) => `${source.directive} ${source.value}`))}`,
      );
    }
    out.push(
      `tries: ${tries}, and a source was only left out after ${report.shrink.repeat} runs that passed in every browser`,
    );
    out.push(`smallest policy under which the scripts pass:`, report.shrink.policy);
    out.push(strengthLine(report.shrink.strength));
    for (const finding of report.shrink.strength.findings.filter(
      (entry) => report.verbose || entry.level !== 'low',
    )) {
      out.push(`  ${finding.level}  ${finding.directive}  ${finding.text}`);
    }
  }
  out.push('');
  if (report.outcome === 'holds') {
    out.push(
      `holds for ${some(judgement.holdsFor.scripts, 'script')} and ${some(judgement.holdsFor.pages, 'page')} in ${names(judgement.engines)}`,
    );
  } else if (report.outcome === 'cannot be proven') {
    out.push(`cannot be proven: ${report.nonce ?? ''}`);
  } else if (report.outcome === 'fails') {
    out.push(
      `does not hold: ${some(judgement.failures.length, 'script')} fail and ${some(judgement.refusals.length, 'thing')} refused`,
    );
  } else {
    out.push(
      `not proven: it holds for ${some(judgement.holdsFor.scripts, 'script')} and ${some(judgement.holdsFor.pages, 'page')}, and not for what is named above`,
    );
  }
  out.push(`report in ${report.directory}`);
  return `${out.map((line) => plain(line)).join('\n')}\n`;
}

/** The contract for programs: fields are added, never renamed. */
export function json(report: Report): string {
  const { judgement, coverage } = report;
  const document = {
    version: 1,
    tool: 'cspprove',
    toolVersion: report.version,
    command: report.command,
    outcome: report.outcome,
    exit: report.exit,
    cannotProve: report.nonce ?? null,
    site: report.site,
    policy: {
      file: report.policy.file,
      sources: report.policy.sources,
      leftOut: report.policy.left,
      weak: report.policy.strength.weak,
      solid: report.policy.strength.solid,
      findings: report.policy.strength.findings,
    },
    engines: judgement.counts.map((row) => ({
      engine: row.engine,
      without: row.without ?? null,
      with: row.with ?? null,
    })),
    failures: judgement.failures,
    refused: judgement.refusals,
    notProven: unseen(report),
    notCovered: limits(report),
    pages: { listed: coverage.listed, visited: coverage.visited, unvisited: coverage.unvisited },
    siteCspRemoved: judgement.siteCsp,
    metaPolicy: judgement.metaCsp,
    staticNonce: judgement.staticNonce,
    notes: [...judgement.notes, ...report.notes],
    holdsFor: judgement.holdsFor,
    shrink:
      report.shrink === undefined
        ? null
        : {
            policy: report.shrink.policy,
            removed: report.shrink.removed,
            needed: report.shrink.needed,
            kept: report.shrink.kept,
            tries: report.shrink.tries,
            repeat: report.shrink.repeat,
            solid: report.shrink.strength.solid,
            weak: report.shrink.strength.weak,
          },
  };
  return `${safeJson(document)}\n`;
}

export function coverageFile(report: Report): string {
  const lines = ['visited by the scripts'];
  for (const page of report.coverage.visited) {
    lines.push(`  ${page.path}  ${names(page.engines)}`);
  }
  lines.push(
    '',
    report.coverage.listed ? 'in the list and not visited' : 'no list of pages was given',
  );
  for (const page of report.coverage.unvisited) {
    lines.push(`  ${page.path}  not in ${names(page.engines)}`);
  }
  return `${lines.map((line) => plain(line)).join('\n')}\n`;
}

/** Files of a run: the directory is for the owner only. */
export function save(directory: string, files: Record<string, string>): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!statSync(directory).isDirectory()) {
    throw new Error(`${directory} is not a folder`);
  }
  chmodSync(directory, 0o700);
  for (const [name, content] of Object.entries(files)) {
    const path = join(directory, name);
    const partial = join(directory, `.${name}.${process.pid}`);
    writeFileSync(partial, content, { mode: 0o600, flag: 'wx' });
    renameSync(partial, path);
  }
}
