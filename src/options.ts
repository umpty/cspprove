import { readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { plain } from './redact.ts';

export class UsageError extends Error {}

export const engines = ['chromium', 'firefox', 'webkit'] as const;
export type Engine = (typeof engines)[number];

export interface Options {
  command: 'run' | 'shrink' | 'check';
  site: string | undefined;
  policy: string;
  scripts: string | undefined;
  config: string | undefined;
  browsers: Engine[];
  pages: string | undefined;
  out: string;
  repeat: number;
  seconds: number;
  allowHost: string[];
  production: boolean;
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  strict: boolean;
  help: boolean;
  version: boolean;
}

export const help = `usage: cspprove run --site <origin> --policy <file> --scripts <path> [options]
       cspprove shrink --site <origin> --policy <file> --scripts <path> [options]
       cspprove check --policy <file> [--strict] [--json]

run      runs your Playwright scripts without and with the policy, and compares
shrink   as run, then takes out each source in turn to find the smallest policy
check    looks at the policy as text, without a browser

options:
  --site <origin>       the site, one origin: http://127.0.0.1:3000
  --policy <file>       the policy, as the value of one header
  --scripts <path>      a folder of Playwright scripts, or one script
  --config <file>       the Playwright config of the scripts: its use, timeouts and setup are kept
  --browsers <list>     chromium,firefox,webkit (all three, one at a time)
  --pages <file>        pages of the site, one a line, that scripts should visit
  --out <folder>        where the report goes (cspprove-report)
  --repeat <n>          runs before a source is left out, shrink only (3)
  --timeout <seconds>   longest time of one run of the scripts in one browser (600)
  --allow-host <name>   a site that is not on this machine and may be used as a test site
  --production          the site is not on this machine and not a test site: say so
  --strict              exit 1 when the policy is certainly weak
  --json                one JSON document on stdout
  --quiet               only what failed, was refused or is not proven, and the verdict
  --verbose             progress and every note
  -h, --help, --version

exit codes: 0 holds, 1 does not hold, 2 wrong usage, 3 not proven or could not finish,
            4 cannot be proven: a nonce in the policy file against pages with a new nonce at each load
example: cspprove run --site http://127.0.0.1:3000 --policy policy.txt --scripts e2e/
`;

/** The lines with the commands, for a wrong call. */
export const usageLines = `${help.split('\n\n')[0]}\n`;

function number(text: string | undefined, name: string, fallback: number, max: number): number {
  if (text === undefined) {
    return fallback;
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new UsageError(`${name} is a whole number from 1 to ${max}`);
  }
  return value;
}

export function parse(args: string[]): Options {
  let parsed: ReturnType<typeof read>;
  try {
    parsed = read(args);
  } catch (error) {
    throw new UsageError(
      String(error)
        .replace(/^\w+( \[\w+\])?: /u, '')
        .replace(/\n.*/su, ''),
      { cause: error },
    );
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (values.help === true || values.version === true) {
    return base('check', values, undefined);
  }
  if (command !== 'run' && command !== 'shrink' && command !== 'check') {
    throw new UsageError(
      command === undefined
        ? 'a command is needed: run, shrink or check'
        : `'${command.slice(0, 40)}' is not a command: use run, shrink or check`,
    );
  }
  if (rest.length > 0) {
    throw new UsageError(`unexpected argument '${rest.join(' ').slice(0, 80)}'`);
  }
  return base(command, values, command);
}

function read(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      site: { type: 'string' },
      policy: { type: 'string' },
      scripts: { type: 'string' },
      config: { type: 'string' },
      browsers: { type: 'string' },
      pages: { type: 'string' },
      out: { type: 'string' },
      repeat: { type: 'string' },
      timeout: { type: 'string' },
      'allow-host': { type: 'string', multiple: true },
      production: { type: 'boolean' },
      strict: { type: 'boolean' },
      json: { type: 'boolean' },
      quiet: { type: 'boolean' },
      verbose: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  });
}

function base(
  command: Options['command'],
  values: ReturnType<typeof read>['values'],
  checked: Options['command'] | undefined,
): Options {
  const wanted = values.browsers?.split(',').map((name) => name.trim()) ?? [...engines];
  const browsers = wanted.filter((name): name is Engine => engines.some((known) => known === name));
  if (
    browsers.length !== wanted.length ||
    browsers.length === 0 ||
    new Set(browsers).size !== browsers.length
  ) {
    throw new UsageError('--browsers is a list of chromium, firefox and webkit, each once');
  }
  const options: Options = {
    command,
    site: values.site,
    policy: values.policy ?? '',
    scripts: values.scripts,
    config: values.config,
    browsers,
    pages: values.pages,
    out: values.out ?? 'cspprove-report',
    repeat: number(values.repeat, '--repeat', 3, 20),
    seconds: number(values.timeout, '--timeout', 600, 86400),
    allowHost: values['allow-host'] ?? [],
    production: values.production === true,
    json: values.json === true,
    quiet: values.quiet === true,
    verbose: values.verbose === true,
    strict: values.strict === true,
    help: values.help === true,
    version: values.version === true,
  };
  if (checked !== undefined) {
    if (options.policy === '') {
      throw new UsageError('--policy is needed');
    }
    if (checked !== 'check' && (options.site === undefined || options.scripts === undefined)) {
      throw new UsageError('--site and --scripts are needed');
    }
    if (options.quiet && options.verbose) {
      throw new UsageError('--quiet and --verbose do not go together');
    }
  }
  return options;
}

/** A file given on the command line, read at most to a size. */
export function readSmallFile(path: string, limit: number, what: string): string {
  let size: number;
  try {
    const found = statSync(path);
    if (!found.isFile()) {
      throw new UsageError(`${what} ${plain(path.slice(0, 100))} is not a file`);
    }
    size = found.size;
  } catch (error) {
    if (error instanceof UsageError) {
      throw error;
    }
    throw new UsageError(`${what} ${plain(path.slice(0, 100))} cannot be read`, { cause: error });
  }
  if (size > limit) {
    throw new UsageError(`${what} is larger than ${limit} bytes`);
  }
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new UsageError(`${what} ${path.slice(0, 100)} cannot be read`, { cause: error });
  }
}
