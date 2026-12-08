import Fastify, { LogController } from 'fastify';
import helmet from '@fastify/helmet';
import sensible from '@fastify/sensible';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { readEnv, type ApiEnv } from './env.js';
import { ApiError, verificarEmpresaDaPagina, type RequestContext } from './authz/context.js';
import { ZodError } from 'zod';
import { createDb } from '@wms/db';
import { Redis } from 'ioredis';
import { createQueues } from '@wms/db';
import { registerBling } from './modules/bling.js';
import { registerEstoque } from './modules/estoque.js';
import { registerEstoqueColetor } from './modules/estoque-coletor.js';
import { registerMl } from './modules/ml.js';
import { registerFullImport } from './modules/full-import.js';
import { registerFullPrinting } from './modules/full-print.js';
import { registerModelosEtiquetas } from './modules/modelos-etiquetas.js';
import { registerWebhooks } from './modules/webhooks.js';
import { registerSeparacao } from './modules/separacao.js';
import { registerAuth } from './modules/auth.js';
import { registerEmpresas } from './modules/empresas.js';
import { registerStorage } from './modules/storage.js';
import { contextForToken } from './plugins/auth.js';
import { installSocket } from './plugins/socket.js';
import type { Resources } from './modules/resources.js';

export async function buildApp(config: ApiEnv = readEnv()) {
  const app = Fastify({
    trustProxy: true,
    genReqId: () => randomUUID(),
    logController: new LogController({ requestIdLogLabel: 'request_id' }),
    logger: {
      level: config.LOG_LEVEL,
      serializers: {
        req: (req: { method: string; url?: string; hostname?: string; ip?: string }) => ({
          method: req.method,
          url: req.url?.split('?')[0],
          hostname: req.hostname,
          remoteAddress: req.ip,
        }),
      },
      redact: ['req.headers.cookie', 'req.headers.authorization', 'body.password', 'body.token', 'senha_hash'],
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const db = createDb(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  redis.on('error', () => app.log.warn('Conexão com Redis indisponível.'));
  const queueResources = createQueues(config.REDIS_URL, true);

  const r = { db, redis, io: null as unknown as Resources['io'], queues: queueResources.queues, env: config };

  await app.register(helmet);
  await app.register(sensible);
  await app.register(cookie, { secret: config.SESSION_SECRET });
  await app.register(rateLimit, { max: 100, timeWindow: '1 minute' });

  r.io = installSocket(app, r);

  // Sessão por cookie: o contexto alimenta a autorização de todas as rotas.
  app.addHook('preHandler', async (req) => {
    req.ctx = null;
    const token = req.cookies?.wms_session;
    if (!token) return;
    const ctx = await contextForToken(db, token, req.ip, req.id);
    if (req.routeOptions.url !== '/api/auth/login') verificarEmpresaDaPagina(ctx, req.headers['x-wms-empresa']);
    req.ctx = ctx;
  });

  app.get('/api/health', async () => ({ status: 'ok' }));

  // Erros de domínio saem no formato que o frontend espera: { error: { code, message } }.
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof ApiError) {
      if (error.statusCode >= 500) req.log.error({ err: error }, 'Erro interno');
      return reply
        .code(error.statusCode)
        .send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'validation_error',
          message: 'Dados inválidos.',
          details: error.issues.reduce<Record<string, string[]>>((acc, issue) => {
            const campo = issue.path.join('.') || 'geral';
            (acc[campo] ??= []).push(issue.message);
            return acc;
          }, {}),
        },
      });
    }
    const falhou = error as { statusCode?: number; code?: string; message?: string };
    const status = typeof falhou.statusCode === 'number' ? falhou.statusCode : 500;
    if (status >= 500) req.log.error({ err: error }, 'Erro não tratado');
    return reply.code(status).send({
      error: {
        code: falhou.code ?? 'internal_error',
        message:
          status >= 500 ? 'Não foi possível concluir a operação.' : (falhou.message ?? 'Erro na requisição.'),
      },
    });
  });

  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({ error: { code: 'not_found', message: 'Recurso não encontrado.' } }),
  );

  registerBling(app, r);
  registerEstoque(app, r.db);
  registerEstoqueColetor(app, r.db);
  registerMl(app, r);
  registerFullImport(app, r);
  registerFullPrinting(app, r);
  registerModelosEtiquetas(app, r.db);
  registerWebhooks(app, r);
  registerSeparacao(app, r);
  registerAuth(app, r);
  registerEmpresas(app, r);
  registerStorage(app, r);

  return { app, db, redis, resources: r, close: async () => { await redis.quit(); await queueResources.close(); } };
}

declare module 'fastify' {
  interface FastifyRequest {
    ctx: RequestContext | null;
  }
}
