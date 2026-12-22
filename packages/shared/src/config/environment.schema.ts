import { z } from 'zod';

const booleanFromEnvironment = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

export const EnvironmentSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['error', 'warn', 'log', 'debug', 'verbose'])
      .default('log'),
    DATABASE_ENABLED: booleanFromEnvironment,
    DATABASE_URL: z
      .string()
      .url()
      .refine(
        (value) =>
          value.startsWith('postgres://') || value.startsWith('postgresql://'),
        'DATABASE_URL must use postgres:// or postgresql://',
      )
      .optional(),
    REDIS_ENABLED: booleanFromEnvironment,
    REDIS_URL: z
      .string()
      .url()
      .refine(
        (value) =>
          value.startsWith('redis://') || value.startsWith('rediss://'),
        {
          message: 'REDIS_URL must use redis:// or rediss://',
        },
      )
      .optional(),
    AUTHENTICATION_ENABLED: booleanFromEnvironment,
    AUTHENTICATION_RATE_LIMIT_HMAC_KEY: z.string().min(32).optional(),
    AUTHENTICATION_OUTBOX_ENCRYPTION_KEYS: z.string().min(2).optional(),
    AUTHENTICATION_OUTBOX_ACTIVE_KEY_ID: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,32}$/)
      .optional(),
    AUTHENTICATION_EMAIL_PROVIDER_ENDPOINT: z
      .string()
      .url()
      .optional(),
    AUTHENTICATION_EMAIL_PROVIDER_API_KEY: z.string().min(1).optional(),
    AUTHENTICATION_EMAIL_FROM_ADDRESS: z.string().email().optional(),
    AUTHENTICATION_PUBLIC_APP_URL: z.string().url().optional(),
    AUTHENTICATION_ARGON2_MEMORY_KIB: z.coerce
      .number()
      .int()
      .min(65_536)
      .max(262_144)
      .default(65_536),
    AUTHENTICATION_ARGON2_TIME_COST: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .default(3),
    AUTHENTICATION_ARGON2_PARALLELISM: z.coerce
      .number()
      .int()
      .min(1)
      .max(8)
      .default(4),
  })
  .superRefine((environment, context) => {
    if (environment.DATABASE_ENABLED && !environment.DATABASE_URL) {
      context.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required when DATABASE_ENABLED=true',
      });
    }

    if (environment.REDIS_ENABLED && !environment.REDIS_URL) {
      context.addIssue({
        code: 'custom',
        path: ['REDIS_URL'],
        message: 'REDIS_URL is required when REDIS_ENABLED=true',
      });
    }

    if (environment.AUTHENTICATION_ENABLED && !environment.DATABASE_ENABLED) {
      context.addIssue({
        code: 'custom',
        path: ['AUTHENTICATION_ENABLED'],
        message: 'Authentication requires DATABASE_ENABLED=true',
      });
    }

    if (
      environment.AUTHENTICATION_ENABLED &&
      !environment.AUTHENTICATION_RATE_LIMIT_HMAC_KEY
    ) {
      context.addIssue({
        code: 'custom',
        path: ['AUTHENTICATION_RATE_LIMIT_HMAC_KEY'],
        message:
          'A 32-character HMAC key is required when authentication is enabled',
      });
    }

    if (
      environment.AUTHENTICATION_ENABLED &&
      (!environment.AUTHENTICATION_OUTBOX_ENCRYPTION_KEYS ||
        !environment.AUTHENTICATION_OUTBOX_ACTIVE_KEY_ID)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['AUTHENTICATION_OUTBOX_ENCRYPTION_KEYS'],
        message:
          'A versioned 256-bit email outbox encryption key ring is required when authentication is enabled',
      });
    }

    const providerConfiguration = [
      environment.AUTHENTICATION_EMAIL_PROVIDER_ENDPOINT,
      environment.AUTHENTICATION_EMAIL_PROVIDER_API_KEY,
      environment.AUTHENTICATION_EMAIL_FROM_ADDRESS,
      environment.AUTHENTICATION_PUBLIC_APP_URL,
    ];
    const providerConfigured = providerConfiguration.some(
      (value) => value !== undefined,
    );
    if (providerConfigured && providerConfiguration.some((value) => !value)) {
      context.addIssue({
        code: 'custom',
        path: ['AUTHENTICATION_EMAIL_PROVIDER_ENDPOINT'],
        message:
          'Email provider endpoint, API key, sender address and public app URL must be configured together',
      });
    }

    for (const [name, value] of [
      [
        'AUTHENTICATION_EMAIL_PROVIDER_ENDPOINT',
        environment.AUTHENTICATION_EMAIL_PROVIDER_ENDPOINT,
      ],
      ['AUTHENTICATION_PUBLIC_APP_URL', environment.AUTHENTICATION_PUBLIC_APP_URL],
    ] as const) {
      if (value && new URL(value).protocol !== 'https:') {
        context.addIssue({
          code: 'custom',
          path: [name],
          message: 'Email delivery URLs must use HTTPS',
        });
      }
    }
  });

export type Environment = z.infer<typeof EnvironmentSchema>;

export function parseEnvironment(
  input: Record<string, string | undefined>,
): Environment {
  const result = EnvironmentSchema.safeParse(input);

  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => {
        const name = issue.path.join('.') || 'environment';

        return name + ': ' + issue.message;
      })
      .join('\n');

    throw new Error('Invalid environment configuration:\n' + problems, {
      cause: result.error,
    });
  }

  return result.data;
}
