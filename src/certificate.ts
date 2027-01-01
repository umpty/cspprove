import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

export interface Certificate {
  key: string;
  cert: string;
  /** The hash of the public key, by which Chromium is told to trust this certificate and no other. */
  spki: string;
}

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const length: number[] = [];
  for (let rest = body.length; rest > 0; rest >>= 8) {
    length.unshift(rest & 255);
  }
  const head = body.length < 128 ? [tag, body.length] : [tag, 128 | length.length, ...length];
  return Buffer.concat([Buffer.from(head), body]);
}

const sequence = (...parts: Buffer[]) => tlv(0x30, ...parts);
const algorithm = sequence(tlv(0x06, Buffer.from('2a8648ce3d040302', 'hex')));
const name = sequence(
  tlv(
    0x31,
    sequence(
      tlv(0x06, Buffer.from('550403', 'hex')),
      tlv(0x0c, Buffer.from('cspprove for one run')),
    ),
  ),
);

function time(date: Date): Buffer {
  const text = date
    .toISOString()
    .replace(/[-:T]|\.\d+/gu, '')
    .slice(2);
  return tlv(0x17, Buffer.from(text));
}

/** A certificate that signs itself, made for one run and kept in memory only. */
export function makeCertificate(now = new Date()): Certificate {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const day = 86_400_000;
  const serial = randomBytes(8);
  serial[0] = (serial[0] ?? 0) & 0x7f || 1;
  const signed = sequence(
    tlv(0x02, serial),
    algorithm,
    name,
    sequence(time(new Date(now.getTime() - day)), time(new Date(now.getTime() + 2 * day))),
    name,
    spki,
  );
  const whole = sequence(
    signed,
    algorithm,
    tlv(0x03, Buffer.from([0]), sign('sha256', signed, privateKey)),
  );
  const lines = whole.toString('base64').match(/.{1,64}/gu) ?? [];
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`,
    spki: createHash('sha256').update(spki).digest('base64'),
  };
}
