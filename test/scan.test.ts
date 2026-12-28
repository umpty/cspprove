import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findBypass } from '../src/scan.ts';

test('finds the scripts and the config that ask for bypassCSP, and not the rest', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cspprove-scan-'));
  try {
    mkdirSync(join(directory, 'e2e', 'deep'), { recursive: true });
    mkdirSync(join(directory, 'e2e', 'node_modules'));
    writeFileSync(join(directory, 'e2e', 'a.spec.ts'), 'test.use({ bypassCSP: true });\n');
    writeFileSync(join(directory, 'e2e', 'deep', 'b.spec.ts'), 'nothing');
    writeFileSync(join(directory, 'e2e', 'deep', 'c.spec.js'), 'const x = { bypassCSP: false };');
    writeFileSync(join(directory, 'e2e', 'notes.md'), 'bypassCSP');
    writeFileSync(join(directory, 'e2e', 'node_modules', 'd.js'), 'bypassCSP');
    writeFileSync(join(directory, 'playwright.config.ts'), 'use: { bypassCSP: true }');
    assert.deepEqual(findBypass(join(directory, 'e2e'), join(directory, 'playwright.config.ts')), [
      'a.spec.ts',
      'deep/c.spec.js',
      'playwright.config.ts',
    ]);
    assert.deepEqual(findBypass(join(directory, 'e2e', 'a.spec.ts'), undefined), ['a.spec.ts']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
