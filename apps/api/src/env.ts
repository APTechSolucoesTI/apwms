import { loadRootEnv, resolveWorkspacePath } from '@wms/db';
import { z } from 'zod';
loadRootEnv();

const key = z
  .string()
  .refine(
    (value) => Buffer.from(value, 'base64').length === 32,
    'A chave precisa decodificar para 32 bytes.',
  );

const optionalUrl = z.preprocess((value) => (value === '' ? undefined : value), z.url().optional());

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_URL: z.url(),
  TZ: z.string().default('America/Sao_Paulo'),
  LOG_LEVEL: z.string().default('info'),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  SESSION_SECRET: key,
  CREDENTIALS_ENCRYPTION_KEY: key,
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  STORAGE_DIR: z.string().default('./.data/storage').transform(resolveWorkspacePath),
  MAX_UPLOAD_MB: z.coerce.number().min(1).max(25).default(25),
  BLING_CLIENT_ID: z.string().default(''),
  BLING_CLIENT_SECRET: z.string().default(''),
  BLING_REDIRECT_URI: optionalUrl,
  ML_CLIENT_ID: z.string().default(''),
  ML_CLIENT_SECRET: z.string().default(''),
  ML_REDIRECT_URI: optionalUrl,
  WEBHOOK_BASE_URL: optionalUrl,
});

export type ApiEnv = z.infer<typeof envSchema>;

export function readEnv(): ApiEnv {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success)
    throw new Error(
      `Configuração inválida: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
    );
  return parsed.data;
}
