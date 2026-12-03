import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { Emitter } from '@socket.io/redis-emitter';
import { BlingThrottleError, createDb, createQueues, Storage } from '@wms/db';
import { readEnv } from './env.js';
import { QUEUE_NAMES, socketRedisKey } from '@wms/shared';
import type { WorkerContext } from './context.js';
import { handleSyncBling } from './handlers/sync-bling.js';
import { handleSyncMl } from './handlers/sync-ml.js';
import { handleWebhookBling, recuperarWebhooksBling } from './handlers/webhook-bling.js';
import { handleWebhookMl } from './handlers/webhook-ml.js';
import { handleImprimirEtiquetas } from './handlers/imprimir-etiquetas.js';
import { handleSeparacao } from './handlers/separacao.js';
import { handleBaixaEstoque } from './handlers/baixa-estoque.js';
import { handleCacheImagensBling } from './handlers/cache-imagens-bling.js';

const env = readEnv();
const log = pino({
  level: env.LOG_LEVEL,
  redact: ['password', 'token', 'body', 'encrypted_access_token', 'encrypted_refresh_token', 'segredo'],
});
const db = createDb(env.DATABASE_URL);
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
const queues = createQueues(env.REDIS_URL);
const storage = new Storage(env.STORAGE_DIR, db);
// Emissor compartilhado: o worker avisa a API, que distribui aos navegadores conectados.
// O prefixo precisa ser idêntico ao da API (socketRedisKey).
const io = new Emitter(redis, { key: socketRedisKey(env.REDIS_URL) });

const ctx: WorkerContext = { db, redis, queues: queues.queues, io, env, log, storage };
const filaBling = ctx.queues['wms-sync-bling'];
await filaBling.setGlobalConcurrency(1);
if (env.BLING_REQUESTS_ENABLED) {
  await agendarSincronizacaoPeriodica();
  await filaBling.resume();
}
else await filaBling.pause();

const handlers: Record<string, (c: WorkerContext, job: any) => Promise<unknown>> = {
  'wms-sync-bling': handleSyncBling,
  'wms-sync-ml': handleSyncMl,
  'wms-webhook-bling': handleWebhookBling,
  'wms-webhook-ml': handleWebhookMl,
  'wms-cache-imagens-bling': handleCacheImagensBling,
  'wms-imprimir-etiquetas': handleImprimirEtiquetas,
  'wms-separacao': handleSeparacao,
  'baixa-estoque': handleBaixaEstoque,
};

const workers = QUEUE_NAMES.map(
  (name) =>
    new Worker(
      name,
      async (job) => {
        const handler = handlers[job.name] ?? handlers[name];
        if (!handler) {
          log.warn({ name, jobName: job.name }, 'Fila/job sem handler implementado');
          return;
        }
        log.info({ name, jobId: job.id, jobName: job.name }, 'Processando job');
        try {
          const result = await handler(ctx, job);
          log.info({ name, jobId: job.id, jobName: job.name }, 'Job concluído');
          return result;
        } catch (error) {
          log.error({ name, jobId: job.id, jobName: job.name, error }, 'Job falhou');
          throw error;
        }
      },
      {
        connection: redis,
        // O prefixo precisa ser idêntico ao da API (createQueues), senão o worker
        // consome filas diferentes das que a API publica e os jobs ficam parados.
        prefix: 'wms',
        // A cota por conta é compartilhada no Redis. A fila também serializa
        // alterações de catálogo para evitar concorrência entre cargas.
        concurrency: name === 'wms-cache-imagens-bling' ? 6 : 1,
        settings: {
          backoffStrategy: (tentativas, tipo, erro) => {
            if (tipo !== 'bling') return -1;
            const atraso = (2 ** (tentativas - 1)) * 10_000;
            const jitter = Math.floor(Math.random() * 5_000);
            return Math.max(atraso + jitter, erro instanceof BlingThrottleError ? erro.retryAfterMs : 0);
          },
        },
      },
    ),
);

log.info(`Worker WMS iniciado. Filas: ${QUEUE_NAMES.join(', ')}`);

let recuperacaoWebhooks: Promise<void> | undefined;
function verificarRecebimentosBling() {
  if (recuperacaoWebhooks) return;
  recuperacaoWebhooks = recuperarWebhooksBling(ctx)
    .catch((error: unknown) => log.warn({ error }, 'Não foi possível recuperar recebimentos Bling pendentes'))
    .finally(() => { recuperacaoWebhooks = undefined; });
}
verificarRecebimentosBling();
const intervaloRecuperacaoWebhooks = setInterval(verificarRecebimentosBling, 5 * 60_000).unref();

/**
 * Reconciliação opcional por conexão. Com intervalo zero, remove agendas
 * antigas e mantém a atualização por webhook.
 */
async function agendarSincronizacaoPeriodica() {
  const every = env.WORKER_SYNC_EVERY_SECONDS * 1000;
  const conexoes = every === 0 ? [] : await db
    .selectFrom('integracao_bling')
    .select(['id', 'empresa_id'])
    .where('encrypted_access_token', 'is not', null)
    .where('empresa_bling_id', 'is not', null)
    .execute();
  const fila = ctx.queues['wms-sync-bling'];
  const ativos = new Set(conexoes.map(({ id }) => `bling-incremental-${id}`));
  for (const { key } of await fila.getJobSchedulers()) {
    if ((key.startsWith('sync-bling-') || key.startsWith('bling-incremental-')) && !ativos.has(key)) {
      await fila.removeJobScheduler(key);
    }
  }
  for (const conexao of conexoes) {
    const key = `bling-incremental-${conexao.id}`;
    const existente = await fila.getJobScheduler(key);
    if (existente?.every === every) continue;
    await fila.upsertJobScheduler(key, { every, startDate: new Date(Date.now() + every) }, {
      name: 'sync',
      data: { empresaId: conexao.empresa_id, integracaoId: conexao.id, modo: 'incremental' },
      opts: { attempts: 3, backoff: { type: 'bling' } },
    });
  }
}

async function atualizarAgendas() {
  await agendarSincronizacaoPeriodica().catch((error) =>
    log.warn({ error }, 'Não foi possível atualizar as agendas do Bling'),
  );
}

if (env.BLING_REQUESTS_ENABLED && env.WORKER_SYNC_EVERY_SECONDS > 0) {
  setInterval(() => {
    void atualizarAgendas();
  }, Math.min(env.WORKER_SYNC_EVERY_SECONDS, 300) * 1000).unref();
} else if (!env.BLING_REQUESTS_ENABLED) {
  log.info('Chamadas ao Bling pausadas pela configuração do WMS.');
} else {
  log.info('Bling ativo por webhook e consultas pontuais.');
}

const shutdown = async () => {
  clearInterval(intervaloRecuperacaoWebhooks);
  await Promise.all(workers.map((w) => w.close()));
  await redis.quit();
  await queues.close();
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
