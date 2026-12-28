export class PolicyError extends Error {}

export interface Directive {
  name: string;
  sources: string[];
}

export interface Policy {
  directives: Directive[];
  /** Directives that were named twice: browsers keep the first, so the later ones are dropped. */
  repeated: string[];
}

export interface Source {
  directive: string;
  value: string;
}

const limit = 16384;
const headerName = /^content-security-policy(-report-only)?\s*:/iu;
/** Directives whose words are not sources, or that send things out of the test. */
const untouched = new Set([
  'sandbox',
  'frame-ancestors',
  'report-uri',
  'report-to',
  'trusted-types',
  'require-trusted-types-for',
  'plugin-types',
  'upgrade-insecure-requests',
  'block-all-mixed-content',
]);
/** Words that only narrow a directive: taking them out would loosen the policy. */
const narrowing = new Set(["'none'", "'strict-dynamic'", "'report-sample'"]);
const guarded = /^'(nonce-.+|(sha256|sha384|sha512)-.+)'$/iu;

export function parsePolicy(input: string): Policy {
  let text = input.trim();
  const named = headerName.exec(text);
  if (named !== null) {
    if (named[1] !== undefined) {
      throw new PolicyError(
        'a Content-Security-Policy-Report-Only policy cannot be proven: it enforces nothing',
      );
    }
    text = text.slice(named[0].length);
  }
  if (text.length > limit) {
    throw new PolicyError(`the policy is longer than ${limit} characters`);
  }
  if (/[\p{Cc}\p{Cf}]/u.test(text.replace(/[\n\r\t]/gu, ' '))) {
    throw new PolicyError('the policy has control or invisible characters');
  }
  if (text.includes(',')) {
    throw new PolicyError(
      'the policy has a comma: it is more than one policy. Prove them one at a time',
    );
  }
  const directives: Directive[] = [];
  const repeated: string[] = [];
  for (const part of text.split(';')) {
    const words = part
      .trim()
      .split(/\s+/u)
      .filter((word) => word !== '');
    const [first, ...sources] = words;
    if (first === undefined) {
      continue;
    }
    const name = first.toLowerCase();
    if (!/^[a-z][a-z0-9-]*$/u.test(name)) {
      throw new PolicyError(`'${first.slice(0, 40)}' is not the name of a directive`);
    }
    if (directives.some((known) => known.name === name)) {
      repeated.push(name);
      continue;
    }
    directives.push({ name, sources });
  }
  if (directives.length === 0) {
    throw new PolicyError('the policy is empty');
  }
  return { directives, repeated };
}

export function serialize(policy: Policy): string {
  return policy.directives.map(({ name, sources }) => [name, ...sources].join(' ')).join('; ');
}

/** What the browser is given in the test: the places the policy reports to are left out, so nothing leaves the machine. */
export function forTest(policy: Policy): { text: string; left: string[] } {
  const left = policy.directives.filter(
    ({ name }) => name === 'report-uri' || name === 'report-to',
  );
  const kept = policy.directives.filter(
    ({ name }) => name !== 'report-uri' && name !== 'report-to',
  );
  return {
    text: serialize({ directives: kept, repeated: [] }),
    left: left.map(({ name }) => name),
  };
}

/** The sources that may be taken out one by one. */
export function sources(policy: Policy): Source[] {
  return unique(
    policy.directives
      .filter(({ name }) => !untouched.has(name))
      .flatMap(({ name, sources: values }) =>
        values
          .filter((value) => !narrowing.has(value.toLowerCase()))
          .map((value) => ({ directive: name, value })),
      ),
  );
}

function unique(list: Source[]): Source[] {
  return list.filter(
    (item, index) => list.findIndex((other) => label(other) === label(item)) === index,
  );
}

export function label(source: Source): string {
  return `${source.directive} ${source.value}`;
}

/** The policy with some sources taken out. A directive without sources says 'none', which is what it means. */
export function without(policy: Policy, removed: Source[]): Policy {
  const directives = policy.directives.map(({ name, sources: values }) => {
    const gone = removed.filter((source) => source.directive === name).map(({ value }) => value);
    const kept = values.filter((value) => !gone.includes(value));
    return { name, sources: kept.length === 0 && values.length > 0 ? ["'none'"] : kept };
  });
  return { directives, repeated: [] };
}

/** Taking out every nonce and hash of a directive that also has 'unsafe-inline' would switch that on. */
export function loosens(policy: Policy, removed: Source[]): boolean {
  return policy.directives.some(({ name, sources: values }) => {
    const hadGuard = values.some((value) => guarded.test(value));
    const stays = values.filter(
      (value) => !removed.some((source) => source.directive === name && source.value === value),
    );
    return (
      hadGuard &&
      !stays.some((value) => guarded.test(value)) &&
      stays.some((value) => value.toLowerCase() === "'unsafe-inline'")
    );
  });
}
