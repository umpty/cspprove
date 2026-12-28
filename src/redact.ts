const controls = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
const urls = /\b(?:https?|wss?|ftp):\/\/[^\s"'<>`)\]]+/giu;
const assignment =
  /\b(token|secret|password|passwd|pwd|session|sessionid|sid|auth|key|apikey|api_key|bearer|jwt|csrf|code)\b(\s*[=:]\s*)[^\s&;,"']+/giu;
const header = /\b(cookie|set-cookie|authorization|proxy-authorization)\b\s*:[^\n]*/giu;
// biome-ignore lint/suspicious/noControlCharactersInRegex: colour codes of a terminal are cut out on purpose
const ansi = /\u001b\[[0-9;]*m/gu;
const jwt = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/gu;
const long = /\b(?=[A-Za-z0-9+/_=-]*\d)(?=[A-Za-z0-9+/_=-]*[A-Za-z])[A-Za-z0-9+/_=-]{32,}\b/gu;
const bearer = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gu;

/** Makes text that is not ours harmless to print: control, invisible and direction characters are written out. */
export function plain(text: string): string {
  return text.replace(controls, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
  });
}

const invisible = /[\u0080-\u009f\p{Cf}\u2028\u2029]/gu;

/** A JSON document with the invisible and direction characters written as escapes, which a parser turns back into themselves. */
export function safeJson(value: unknown): string {
  const unit = (code: number) => `\\u${code.toString(16).padStart(4, '0')}`;
  return JSON.stringify(value, null, 2).replace(invisible, (character) =>
    [...character.split('')].map((part) => unit(part.charCodeAt(0))).join(''),
  );
}

function hidePath(path: string): string {
  return path
    .split('/')
    .map((part) => (part.length >= 16 && /\d/u.test(part) && /[A-Za-z]/u.test(part) ? ':id' : part))
    .join('/');
}

/** An address without what may carry a secret: user, password, query and fragment, and long mixed segments. */
export function cleanAddress(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return plain(text.slice(0, 80));
  }
  if (
    url.protocol === 'http:' ||
    url.protocol === 'https:' ||
    url.protocol === 'ws:' ||
    url.protocol === 'wss:'
  ) {
    return plain(`${url.origin}${hidePath(url.pathname)}`);
  }
  return plain(`${url.protocol}`);
}

/** The path of a page, as a script visited it: no query, no fragment. */
export function pagePath(text: string): string {
  try {
    const url = new URL(text);
    return plain(hidePath(url.pathname));
  } catch {
    return plain(text.slice(0, 80));
  }
}

/** Free text, such as an error message of a script: addresses are cleaned, secrets and cookies hidden. */
export function scrub(text: string): string {
  return plain(
    text
      .replace(header, (_, name: string) => `${name}: hidden`)
      .replace(urls, (address) => cleanAddress(address))
      .replace(bearer, (_, kind: string) => `${kind} hidden`)
      .replace(jwt, 'hidden')
      .replace(long, 'hidden')
      .replace(assignment, (_, name: string, sign: string) => `${name}${sign}hidden`),
  );
}

/** The first line of a message, cut at a length, never in the middle of a word without saying so. */
export function firstLine(text: string, limit = 160): string {
  const line = scrub(
    text
      .replace(ansi, '')
      .split('\n')
      .find((part) => part.trim() !== '') ?? '',
  ).trim();
  return line.length > limit ? `${line.slice(0, limit - 3)}...` : line;
}
