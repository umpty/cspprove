import { CspEvaluator } from 'csp_evaluator/dist/evaluator.js';
import { CspParser } from 'csp_evaluator/dist/parser.js';
import { type Policy, serialize } from './policy.ts';

export type Level = 'high' | 'medium' | 'low';

export interface Finding {
  level: Level;
  id: string;
  directive: string;
  text: string;
}

export interface Strength {
  /** Something is certainly wrong: scripts can run inline, a way around is known, or a nonce is written in the file. */
  weak: boolean;
  /** Nothing of medium weight or worse is known. It is not a promise that the policy is strict. */
  solid: boolean;
  findings: Finding[];
}

const hostWithPath = /^[^/\s'*]+\/\S+/u;
const scheme = /^[a-z][a-z0-9+.-]*:\/\//iu;

function level(severity: number): Level {
  if (severity <= 20) {
    return 'high';
  }
  return severity <= 40 ? 'medium' : 'low';
}

/** What is known about the policy as text, from the evaluator of Google and from the rules of this program. */
export function assess(policy: Policy): Strength {
  const text = serialize(policy);
  const own: Finding[] = [];
  const scripts =
    policy.directives.find(({ name }) => name === 'script-src') ??
    policy.directives.find(({ name }) => name === 'default-src');
  for (const { name, sources } of policy.directives) {
    for (const value of sources) {
      if (/^'nonce-/iu.test(value)) {
        own.push({
          level: 'high',
          id: 'static-nonce',
          directive: name,
          text: 'a nonce written in the policy is the same in every answer, so it protects nothing',
        });
      } else if (name !== 'sandbox' && hostWithPath.test(value.replace(scheme, ''))) {
        own.push({
          level: 'low',
          id: 'path-after-redirect',
          directive: name,
          text: `${value}: after a redirect the browser no longer compares the path, so the path promises more than it does`,
        });
      }
    }
  }
  if (scripts?.sources.some((value) => value.toLowerCase() === "'strict-dynamic'")) {
    const ignored = scripts.sources.filter(
      (value) => !value.startsWith("'") && value !== '*' && !/^[a-z][a-z0-9+.-]*:$/iu.test(value),
    );
    if (ignored.length > 0 || scripts.sources.some((value) => value.toLowerCase() === "'self'")) {
      own.push({
        level: 'low',
        id: 'strict-dynamic-ignores-hosts',
        directive: scripts.name,
        text: "with 'strict-dynamic' browsers ignore host names and 'self' for scripts",
      });
    }
  }
  for (const name of new Set(policy.repeated)) {
    own.push({
      level: 'low',
      id: 'repeated-directive',
      directive: name,
      text: 'named twice: a browser keeps the first and ignores the rest',
    });
  }
  const found = new CspEvaluator(new CspParser(text).csp).evaluate().map((finding) => ({
    level: level(finding.severity),
    id: `evaluator-${finding.type}`,
    directive: finding.directive,
    text: finding.description,
  }));
  const findings = [...found, ...own].filter(
    (finding, index, all) =>
      all.findIndex(
        (other) =>
          other.id === finding.id &&
          other.directive === finding.directive &&
          other.text === finding.text,
      ) === index,
  );
  return {
    weak: findings.some((finding) => finding.level === 'high'),
    solid: !findings.some((finding) => finding.level !== 'low'),
    findings,
  };
}
