import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { plain } from './redact.ts';

const limit = { files: 2000, bytes: 1_048_576 };
const code = /\.(?:[cm]?[jt]s|[jt]sx)$/u;

/** The files of the scripts, and of the config, that ask for bypassCSP. The policy is enforced whatever they ask for. */
export function findBypass(scripts: string, config: string | undefined): string[] {
  const found: string[] = [];
  let seen = 0;
  const look = (path: string, root: string): void => {
    seen += 1;
    try {
      if (statSync(path).size <= limit.bytes && readFileSync(path, 'utf8').includes('bypassCSP')) {
        found.push(plain(relative(root, path) || path));
      }
    } catch {
      return;
    }
  };
  const walk = (directory: string, root: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (seen >= limit.files || entry.name === 'node_modules' || entry.name.startsWith('.')) {
        continue;
      }
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path, root);
      } else if (entry.isFile() && code.test(entry.name)) {
        look(path, root);
      }
    }
  };
  if (statSync(scripts).isDirectory()) {
    walk(scripts, scripts);
  } else {
    look(scripts, join(scripts, '..'));
  }
  if (config !== undefined) {
    look(config, join(config, '..'));
  }
  return found;
}
