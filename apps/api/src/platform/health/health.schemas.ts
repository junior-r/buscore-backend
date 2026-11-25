import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const healthSchema = z
  .object({
    status: z.literal('ok'),
    service: z.literal('buscore-api'),
    version: z.string(),
    uptimeSeconds: z.number().int().nonnegative(),
    time: z.iso.datetime(),
  })
  .meta({ id: 'Health' });

export class HealthDto extends createZodDto(healthSchema) {}
