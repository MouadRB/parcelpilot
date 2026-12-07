import { z } from 'zod';
import { badRequest } from './errors';

export const uuidSchema = z.string().uuid();

/** Validates a path parameter as a UUID (avoids database errors on malformed ids). */
export function parseUuid(value: unknown, name = 'id'): string {
  const result = uuidSchema.safeParse(value);
  if (!result.success) throw badRequest('INVALID_ID', `Parameter "${name}" must be a valid UUID`);
  return result.data;
}

export const paginationSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const addressSchema = z.object({
  street: z.string().trim().min(1).max(200),
  city: z.string().trim().min(1).max(100),
  postalCode: z.string().trim().min(1).max(20),
  country: z.string().trim().min(2).max(100),
});

export type Address = z.infer<typeof addressSchema>;
