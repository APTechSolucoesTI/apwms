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
  // As credenciais do Bling e do Mercado Livre NÃO vêm do .env: são informadas
  // na tela Configurações → Integrações e gravadas (criptografadas) no banco.
  // Só sobram no ambiente os segredos que a aplicação usa para si mesma.
  WEBHOOK_BASE_URL: optionalUrl,
  BLING_REQUESTS_ENABLED: z.stringbool().default(false),
  BLING_ORCAMENTO_DIARIO: z.coerce.number().int().min(1).max(120_000).default(1000),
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
