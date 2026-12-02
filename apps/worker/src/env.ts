import { loadRootEnv, resolveWorkspacePath } from '@wms/db';
import { z } from 'zod';
loadRootEnv();

const key = z
  .string()
  .refine(
    (value) => Buffer.from(value, 'base64').length === 32,
    'A chave precisa decodificar para 32 bytes.',
  );

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  SESSION_SECRET: key,
  CREDENTIALS_ENCRYPTION_KEY: key,
  APP_URL: z.url().default('http://localhost:8080'),
  LOG_LEVEL: z.string().default('info'),
  STORAGE_DIR: z.string().default('./.data/storage').transform(resolveWorkspacePath),
  BLING_REQUESTS_ENABLED: z.stringbool().default(false),
  /** Intervalo opcional da reconciliação incremental. Zero usa webhooks e consultas pontuais. */
  WORKER_SYNC_EVERY_SECONDS: z.coerce.number().int().nonnegative().default(0),
});

export type WorkerEnv = z.infer<typeof envSchema>;

export function readEnv(): WorkerEnv {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success)
    throw new Error(
      `Configuração inválida: ${parsed.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    );
  return parsed.data;
}
