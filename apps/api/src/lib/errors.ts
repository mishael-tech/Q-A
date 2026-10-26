import type { ZodType, ZodTypeDef } from 'zod';

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code = 'error',
    public readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const notFound = (what = 'Not found') => new HttpError(404, what, 'not_found');
export const forbidden = (msg = 'Forbidden') => new HttpError(403, msg, 'forbidden');
export const unauthorized = (msg = 'Please sign in') => new HttpError(401, msg, 'unauthorized');
export const badRequest = (msg: string, code = 'bad_request') => new HttpError(400, msg, code);
export const conflict = (msg: string, code = 'conflict') => new HttpError(409, msg, code);
export const tooMany = (retryAfterSec: number) =>
  new HttpError(429, 'Too many requests. Please wait a moment.', 'rate_limited', {
    'retry-after': String(retryAfterSec),
  });

/** Validates input with a zod schema and throws a 400 with readable messages on failure. */
export function parse<O, I = O>(schema: ZodType<O, ZodTypeDef, I>, input: unknown): O {
  const result = schema.safeParse(input);
  if (!result.success) {
    const msg = result.error.issues
      .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
      .join('; ');
    throw new HttpError(400, msg, 'validation_error');
  }
  return result.data;
}
