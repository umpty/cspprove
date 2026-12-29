import type { EngineRun, Script } from '../src/engine.ts';
import type { Event } from '../src/events.ts';

export function script(label: string, status: Script['status'], start: number, error = ''): Script {
  return {
    key: `${label} title`,
    label,
    status,
    duplicate: false,
    start,
    end: start + 1000,
    error,
  };
}

export function run(
  engine: string,
  scripts: Script[],
  events: Event[] = [],
  extra: Partial<EngineRun> = {},
): EngineRun {
  const base: Event[] = [
    { t: 'context', time: 1, engine, overrides: [] },
    {
      t: 'page',
      time: 2,
      path: '/',
      frame: 'main',
      status: 200,
      siteCsp: false,
      metaCsp: false,
      nonces: [],
    },
  ];
  return {
    engine,
    problem: undefined,
    scripts,
    events: [...base, ...events],
    canary: 'none',
    refusedEarly: false,
    reportsHeard: undefined,
    ...extra,
  };
}

export function refused(
  time: number,
  path: string,
  blocked: string,
  directive = 'img-src',
  ours = true,
): Event {
  return { t: 'violation', time, path, blocked, directive, disposition: 'enforce', ours };
}

export function loaded(
  time: number,
  path: string,
  extra: { siteCsp?: boolean; metaCsp?: boolean; nonces?: string[] } = {},
): Event {
  return {
    t: 'page',
    time,
    path,
    frame: 'main',
    status: 200,
    siteCsp: false,
    metaCsp: false,
    nonces: [],
    ...extra,
  };
}
