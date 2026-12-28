import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Site, startSite } from './site.ts';

export const fixtures = join(import.meta.dirname, 'fixtures');
export const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');

export interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
  out: string;
}

/** Ends a run with a signal after some time. */
export interface Stop {
  after: number;
  signal: NodeJS.Signals;
}

export interface Harness {
  site: Site;
  directory: string;
  policy(text: string): string;
  cspprove(
    args: string[],
    policy?: string,
    stop?: Stop,
    env?: Record<string, string>,
  ): Promise<Result>;
  /** What is left in the folder for temporary files of the runs. */
  leftovers(): string[];
  everything(result: Result): string;
  stop(): Promise<void>;
}

export async function harness(): Promise<Harness> {
  const site = await startSite();
  const directory = mkdtempSync(join(tmpdir(), 'cspprove-test-'));
  const temporary = join(directory, 'tmp');
  mkdirSync(temporary);
  let count = 0;
  const policy = (text: string) =>
    text
      .replaceAll('SITE', site.site)
      .replaceAll('CDN', site.cdn)
      .replaceAll('PAY', site.pay)
      .replaceAll('RARE', site.rare);
  return {
    site,
    directory,
    policy,
    async cspprove(args, text, stop, extra) {
      count += 1;
      const out = join(directory, `out-${count}`);
      const file = join(directory, `policy-${count}.txt`);
      writeFileSync(file, policy(text ?? "default-src 'none'"));
      const child = spawn(
        process.execPath,
        [cli, ...args.map(policy), '--policy', file, '--out', out],
        {
          cwd: directory,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, TMPDIR: temporary, ...extra },
        },
      );
      if (stop !== undefined) {
        setTimeout(() => child.kill(stop.signal), stop.after);
      }
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      const [status] = await once(child, 'close');
      return { status, stdout, stderr, out };
    },
    leftovers() {
      return readdirSync(temporary).filter((name) => name.startsWith('cspprove-'));
    },
    everything(result) {
      const files = (path: string): string[] =>
        readdirSync(path).flatMap((name) => {
          const full = join(path, name);
          return statSync(full).isDirectory() ? files(full) : [readFileSync(full, 'utf8')];
        });
      let found: string[] = [];
      try {
        found = files(result.out);
      } catch {
        found = [];
      }
      return [result.stdout, result.stderr, ...found].join('\n');
    },
    async stop() {
      await site.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
