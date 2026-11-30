import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { Emitter } from '@socket.io/redis-emitter';
import { createDb, createQueues, Storage } from '@wms/db';
import { readEnv } from './env.js';
import { QUEUE_NAMES, socketRedisKey } from '@wms/shared';
import type { WorkerContext } from './context.js';
import { handleSyncBling } from './handlers/sync-bling.js';
import { handleSyncMl } from './handlers/sync-ml.js';
import { handleWebhookBling } from './handlers/webhook-bling.js';
import { handleWebhookMl } from './handlers/webhook-ml.js';
import { handleImprimirEtiquetas } from './handlers/imprimir-etiquetas.js';
import { handleSeparacao } from './handlers/separacao.js';
import { handleBaixaEstoque } from './handlers/baixa-estoque.js';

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

const handlers: Record<string, (c: WorkerContext, job: any) => Promise<unknown>> = {
  'wms-sync-bling': handleSyncBling,
  'wms-sync-ml': handleSyncMl,
  'wms-webhook-bling': handleWebhookBling,
  'wms-webhook-ml': handleWebhookMl,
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
        // Uma sincronização por vez: duas syncs do mesmo token somariam o
        // ritmo e estourariam o limite de 3 req/s do Bling.
        concurrency: 1,
      },
    ),
);

log.info(`Worker WMS iniciado. Filas: ${QUEUE_NAMES.join(', ')}`);

/**
 * Sincronização periódica do catálogo.
 *
 * O webhook do Bling é o caminho principal (evento chega e o WMS atualiza na
 * hora), mas ele depende de o webhook estar cadastrado no painel do Bling e
 * pode falhar silenciosamente. Esta rotina é a rede de segurança: garante que
 * o catálogo fique consistente mesmo sem webhook.
 *
 * Agenda uma sincronização por CONEXÃO (não por empresa): a Nadel tem três
 * unidades no Bling e cada uma tem o seu catálogo.
 */
async function agendarSincronizacaoPeriodica() {
  const conexoes = await db
    .selectFrom('integracao_bling')
    .select(['id', 'empresa_id', 'nome'])
    .where('encrypted_access_token', 'is not', null)
    .execute();
  if (!conexoes.length) return;

  for (const conexao of conexoes) {
    await ctx.queues['wms-sync-bling']
      .upsertJobScheduler(
        `sync-bling-${conexao.id}`,
        { every: env.WORKER_SYNC_EVERY_SECONDS * 1000 },
        {
          name: 'sync',
          data: { empresaId: conexao.empresa_id, integracaoId: conexao.id },
          opts: { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
        },
      )
      .catch((error) =>
        log.warn({ error, integracaoId: conexao.id }, 'Não foi possível agendar a sincronização periódica'),
      );
  }
  log.info(
    { conexoes: conexoes.length, aCadaSegundos: env.WORKER_SYNC_EVERY_SECONDS },
    'Sincronização periódica agendada',
  );
}

await agendarSincronizacaoPeriodica();
// Reagenda ao subir, para que uma reinicialização do worker não apague o job.
setInterval(() => {
  void agendarSincronizacaoPeriodica();
}, env.WORKER_SYNC_EVERY_SECONDS * 1000).unref();

const shutdown = async () => {
  await Promise.all(workers.map((w) => w.close()));
  await redis.quit();
  await queues.close();
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
