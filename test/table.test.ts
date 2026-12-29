import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const brief = readFileSync(join(root, 'docs', 'brief.md'), 'utf8');
const sources = readdirSync(join(root, 'test'))
  .filter((name) => name.endsWith('.test.ts'))
  .map((name) => readFileSync(join(root, 'test', name), 'utf8'))
  .join('\n');
const words = new Set(['answered', 'reported', 'not proven', 'blocked']);

function rows(): string[][] {
  const part =
    brief.split('## How a document or script comes in without the policy')[1]?.split('\n## ')[0] ??
    '';
  return part
    .split('\n')
    .filter(
      (line) => line.startsWith('| ') && !line.startsWith('| ---') && !line.startsWith('| Way in'),
    )
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

function exists(name: string): boolean {
  const named = /^a refusal on (\w+)$/u.exec(name)?.[1];
  return named === undefined ? sources.includes(name) : sources.includes(`name: '${named}'`);
}

test('the brief has the table of ways in, and it is not short', () => {
  assert.ok(rows().length >= 14, `${rows().length} rows`);
});

test('every cell of the table is a word that the run can say', () => {
  for (const row of rows()) {
    assert.equal(row.length, 5, row.join(' | '));
    for (const cell of row.slice(1, 4)) {
      assert.ok(words.has(cell), `${row[0]}: ${cell}`);
    }
  }
});

test('every row names a test that exists', () => {
  for (const row of rows()) {
    assert.ok(exists(row[4] ?? ''), `${row[0]}: no test called '${row[4]}'`);
  }
});

test('where the table says not proven for a browser, the README says it too', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  for (const row of rows()) {
    if (row.slice(1, 4).includes('not proven')) {
      assert.ok(readme.toLowerCase().includes('not proven'), row[0]);
    }
  }
  assert.match(readme, /object or `embed`|`object` or `embed`/u);
  assert.match(readme, /https page in WebKit|https site in WebKit/u);
});
