import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmac(key: string, value: string): string {
  return createHmac('sha256', key).update(value).digest('base64url');
}

/** Hash of an audience device token, salted per event. This is all the server ever keeps. */
export function anonHash(eventSalt: string, token: string): string {
  return hmac(eventSalt, token);
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Readable temporary password for staff invites, e.g. "kite-4821-amber-ocean". */
export function tempPassword(): string {
  const words = [
    'amber',
    'river',
    'kite',
    'ocean',
    'cedar',
    'mango',
    'lagos',
    'violet',
    'harbor',
    'ember',
    'cobalt',
    'maple',
    'sable',
    'quartz',
    'tulip',
    'zephyr',
    'onyx',
    'coral',
    'birch',
    'delta',
  ];
  const pick = () => words[randomBytes(1)[0]! % words.length]!;
  const num = (randomBytes(2).readUInt16BE(0) % 9000) + 1000;
  return `${pick()}-${num}-${pick()}-${pick()}`;
}
