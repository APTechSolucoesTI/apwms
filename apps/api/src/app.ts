import Fastify, { LogController } from 'fastify';
import helmet from '@fastify/helmet';
import sensible from '@fastify/sensible';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { readEnv, type ApiEnv } from './env.js';
import { ApiError, type RequestContext } from './authz/context.js';
import { createDb } from '@wms/db';
import { Redis } from 'ioredis';
import { createQueues } from '@wms/db';
import type { Resources } from './modules/resources.js';
import { registerBling } from './modules/bling.js';
import { registerMl } from './modules/ml.js';
import { registerWebhooks } from './modules/webhooks.js';
import { registerSeparacao } from './modules/separacao.js';
import { registerAuth } from './modules/auth.js';
import { registerStorage } from './modules/storage.js';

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
  const queueResources = createQueues(config.REDIS_URL);

  const r = { db, redis, queues: queueResources.queues, env: config };

  await app.register(helmet);
  await app.register(sensible);
  await app.register(cookie, { secret: config.SESSION_SECRET });
  await app.register(rateLimit, { max: 100, timeWindow: '1 minute' });

  // Anexa recursos ao request para uso nos módulos.
  app.decorateRequest('resources', r as any);

  // Contexto de sessão (simplificado; preenchido nas rotas autenticadas).
  app.addHook('preHandler', async (req) => {
    req.ctx = null;
    const token = req.cookies?.wms_session;
    if (token) {
      try {
        const { contextForToken } = await import('./plugins/auth.js');
        const ctx = await contextForToken(db, token, req.ip, req.id);
        req.ctx = ctx ?? null;
      } catch {
        req.ctx = null;
      }
    }
  });

  app.get('/api/health', async () => ({ status: 'ok' }));

  registerBling(app, r);
  registerMl(app, r);
  registerWebhooks(app, r);
  registerSeparacao(app, r);
  registerAuth(app, r);
  registerStorage(app, r);

  return { app, db, redis, resources: r, close: async () => { await redis.quit(); await queueResources.close(); } };
}

declare module 'fastify' {
  interface FastifyRequest {
    resources: Resources;
    ctx: RequestContext | null;
  }
}
