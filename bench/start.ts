import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const cli = join(import.meta.dirname, '..', 'dist', 'cli.js');
const turns = 30;
const times: number[] = [];
for (let turn = 0; turn < turns; turn += 1) {
  const begin = process.hrtime.bigint();
  const result = spawnSync(process.execPath, [cli, '--version'], { stdio: 'ignore' });
  if (result.status !== 0) {
    throw new Error('dist/cli.js does not start: run make build first');
  }
  times.push(Number(process.hrtime.bigint() - begin) / 1e6);
}
times.sort((a, b) => a - b);
const median = times[Math.floor(turns / 2)] ?? 0;
console.log(
  `--version, median of ${turns}: ${median.toFixed(0)} ms, slowest ${(times.at(-1) ?? 0).toFixed(0)} ms`,
);
