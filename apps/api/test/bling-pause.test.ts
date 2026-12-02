import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { ApiError } from '../src/authz/context.js';
import { registerBling } from '../src/modules/bling.js';
import type { Resources } from '../src/modules/resources.js';

it('mantém o Bling isolado antes de acessar credenciais, banco, fila ou API', async () => {
  const app = Fastify();
  app.addHook('preHandler', async (req) => {
    req.ctx = {
      userId: '2e48f301-3b51-47a1-bc0e-3f6591670114',
      empresaId: '79bcf0fa-cbdb-453d-9ab1-8bf35d11fd08',
      papel: 'admin', requestId: 'teste', ip: '127.0.0.1', sessionHash: 'teste',
    };
  });
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ApiError) return reply.code(error.statusCode).send({ code: error.code });
    return reply.code(500).send({});
  });

  const resources = new Proxy({ env: { BLING_REQUESTS_ENABLED: false } }, {
    get(target, name) {
      if (name !== 'env') throw new Error('O Bling isolado não pode acessar outros recursos');
      return target.env;
    },
  }) as Resources;
  registerBling(app, resources);
  try {
    for (const url of [
      '/api/integrations/bling/connect',
      '/api/integrations/bling/diagnostico',
      '/api/integrations/bling/sync',
      '/api/produtos/2e48f301-3b51-47a1-bc0e-3f6591670114/sincronizar',
    ]) {
      const response = await app.inject({ method: 'POST', url, payload: {} });
      expect(response.statusCode, url).toBe(503);
      expect(response.json()).toEqual({ code: 'bling_pausado' });
    }
  } finally {
    await app.close();
  }
});
