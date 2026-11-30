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
  /**
   * Intervalo da sincronização periódica de segurança. O caminho principal é o
   * webhook do Bling; esta rotina cobre o caso de o webhook não estar
   * cadastrado. O padrão é generoso porque o Bling limita a 3 requisições por
   * segundo — sincronizar mais que isso só gera 429.
   */
  WORKER_SYNC_EVERY_SECONDS: z.coerce.number().int().positive().default(3600),
  /**
   * Orçamento diário de requisições ao Bling, por token. O cliente da Nadel
   * usa a mesma API em outros sistemas: este teto impede que uma sincronização
   * pesada consuma o limite do dia e derrube as outras integrações.
   */
  BLING_ORCAMENTO_DIARIO: z.coerce.number().int().positive().default(8000),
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
