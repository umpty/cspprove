import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class SiteError extends Error {}

export interface Site {
  origin: string;
  host: string;
  kind: 'local' | 'listed' | 'production';
}

export type Resolver = (host: string) => Promise<string[]>;

const resolveAll: Resolver = async (host) =>
  (await lookup(host, { all: true })).map(({ address }) => address);

export function isLoopback(address: string): boolean {
  const plain = address.toLowerCase().replace(/^::ffff:/u, '');
  if (isIP(plain) === 4) {
    return plain.startsWith('127.');
  }
  return plain === '::1';
}

/**
 * The scripts may place orders, so a site that is not on this machine is only used when it is named
 * with --allow-host or the run says --production. The address is looked at, not the name.
 */
export async function checkSite(
  text: string,
  allowed: string[],
  production: boolean,
  resolver: Resolver = resolveAll,
): Promise<Site> {
  let url: URL;
  try {
    url = new URL(text);
  } catch (error) {
    throw new SiteError(
      `'${text.slice(0, 80)}' is not an address. Use one origin such as https://staging.example.com`,
      { cause: error },
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SiteError('the site is an http or https address');
  }
  if (url.username !== '' || url.password !== '') {
    throw new SiteError('the site has no user or password in it: a scripted sign in does that');
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search !== '' || url.hash !== '') {
    throw new SiteError('the site is one origin without a path, a query or a fragment');
  }
  const host = url.hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  let addresses: string[];
  try {
    addresses = isIP(host) === 0 ? await resolver(host) : [host];
  } catch (error) {
    throw new SiteError(`${host} does not resolve`, { cause: error });
  }
  if (addresses.length > 0 && addresses.every(isLoopback)) {
    return { origin: url.origin, host, kind: 'local' };
  }
  if (allowed.some((name) => name.toLowerCase() === host)) {
    return { origin: url.origin, host, kind: 'listed' };
  }
  if (production) {
    return { origin: url.origin, host, kind: 'production' };
  }
  throw new SiteError(
    `${host} is not on this machine and not listed. Scripts can place orders. Name it with --allow-host ${host} when it is a test site, or say --production`,
  );
}
