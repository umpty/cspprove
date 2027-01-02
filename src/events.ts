export type Event =
  | { t: 'hook'; time: number }
  | { t: 'context'; time: number; engine: string; overrides: string[] }
  | {
      t: 'page';
      time: number;
      path: string;
      frame: 'main' | 'frame';
      status: number | null;
      siteCsp: boolean;
      metaCsp: boolean;
      nonces: string[];
    }
  | {
      t: 'violation';
      time: number;
      path: string;
      blocked: string;
      directive: string;
      disposition: string;
      ours: boolean;
    }
  | { t: 'unhooked'; time: number; how: string }
  | { t: 'unapplied'; time: number; path: string; frame: 'main' | 'frame'; reason: string }
  | { t: 'unseen'; time: number; what: string }
  | { t: 'overflow'; time: number; what: 'violations' | 'pages' };

export const canaryPath = '/__cspprove/canary';
export const canaryPolicy = "default-src 'none'";
/** Where a browser sends its reports: a path of the site that the forwarding server answers itself. */
export const reportPath = '/__cspprove/report';
/** Headers that the forwarding server adds to every answer of the site, and the hook reads. */
export const markHeader = 'x-cspprove';
export const noncesHeader = 'x-cspprove-nonces';

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value.map(String)
    : undefined;
}

/** One line of the events file, or nothing when it is not a line this program wrote. */
export function readEvent(line: string): Event | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  const data = record(value);
  const time = number(data?.['time']);
  if (data === undefined || time === undefined) {
    return undefined;
  }
  switch (data['t']) {
    case 'hook':
      return { t: 'hook', time };
    case 'context': {
      const engine = text(data['engine']);
      const overrides = strings(data['overrides']);
      return engine === undefined || overrides === undefined
        ? undefined
        : { t: 'context', time, engine, overrides };
    }
    case 'page': {
      const path = text(data['path']);
      const nonces = strings(data['nonces']);
      const status = data['status'] === null ? null : number(data['status']);
      const frame =
        data['frame'] === 'main' || data['frame'] === 'frame' ? data['frame'] : undefined;
      if (
        path === undefined ||
        nonces === undefined ||
        status === undefined ||
        frame === undefined ||
        typeof data['siteCsp'] !== 'boolean' ||
        typeof data['metaCsp'] !== 'boolean'
      ) {
        return undefined;
      }
      return {
        t: 'page',
        time,
        path,
        frame,
        status,
        siteCsp: data['siteCsp'],
        metaCsp: data['metaCsp'],
        nonces,
      };
    }
    case 'violation': {
      const path = text(data['path']);
      const blocked = text(data['blocked']);
      const directive = text(data['directive']);
      const disposition = text(data['disposition']);
      if (
        path === undefined ||
        blocked === undefined ||
        directive === undefined ||
        disposition === undefined ||
        typeof data['ours'] !== 'boolean'
      ) {
        return undefined;
      }
      return { t: 'violation', time, path, blocked, directive, disposition, ours: data['ours'] };
    }
    case 'unhooked': {
      const how = text(data['how']);
      return how === undefined ? undefined : { t: 'unhooked', time, how };
    }
    case 'unapplied': {
      const path = text(data['path']);
      const reason = text(data['reason']);
      const frame =
        data['frame'] === 'main' || data['frame'] === 'frame' ? data['frame'] : undefined;
      return path === undefined || reason === undefined || frame === undefined
        ? undefined
        : { t: 'unapplied', time, path, frame, reason };
    }
    case 'unseen': {
      const what = text(data['what']);
      return what === undefined ? undefined : { t: 'unseen', time, what };
    }
    case 'overflow': {
      const what =
        data['what'] === 'violations' || data['what'] === 'pages' ? data['what'] : undefined;
      return what === undefined ? undefined : { t: 'overflow', time, what };
    }
    default:
      return undefined;
  }
}
