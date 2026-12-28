#!/usr/bin/env node
import { running, stop } from './engine.ts';
import { run, type World } from './run.ts';

const cleanup: World['cleanup'] = new Set();
const signals = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

for (const [signal, number] of Object.entries(signals)) {
  process.once(signal, () => {
    for (const child of running) {
      stop(child);
    }
    const leave = () => process.exit(128 + number);
    setTimeout(leave, 3000).unref();
    Promise.allSettled([...cleanup].map((clean) => clean())).then(leave, leave);
  });
}

process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE' && error.code !== 'EOF') {
    process.stderr.write(`cspprove: ${error.message}\n`);
    process.exitCode = 3;
  }
});

const status = await run(process.argv.slice(2), {
  out: process.stdout,
  err: process.stderr,
  cleanup,
});
process.exitCode ||= status;
setTimeout(() => process.exit(), 10_000).unref();
