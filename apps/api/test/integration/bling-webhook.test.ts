import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createDb, createQueues, encryptSecret, migrate } from '@wms/db';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/authz/context.js';
import { registerWebhooks } from '../../src/modules/webhooks.js';
import type { Resources } from '../../src/modules/resources.js';

const database = process.env.WMS_CATALOG_TEST_DATABASE_URL;
const redis = process.env.WMS_TEST_REDIS_URL;

describe.skipIf(!database || !redis)('recebimento Bling com PostgreSQL e BullMQ', () => {
  const db = createDb(database ?? '');
  const empresa = randomUUID();
  const integracao = randomUUID();
  const companyId = 'teste-' + randomUUID();
  const segredo = 'somente-teste-local';
  const key = randomBytes(32).toString('base64');
  const app = Fastify();
  let fila: ReturnType<typeof createQueues>;

  beforeAll(async () => {
    if ([database!, redis!].some((url) => new URL(url).hostname !== '127.0.0.1')) {
      throw new Error('Use PostgreSQL e Redis locais e descartáveis.');
    }
    await migrate(database!);
    await db.insertInto('empresas').values({ id: empresa, nome: 'Teste webhook', slug: empresa }).execute();
    await db.insertInto('integracao_bling').values({
      id: integracao, empresa_id: empresa, client_id: 'teste',
      empresa_bling_id: companyId, encrypted_client_secret: encryptSecret(segredo, key),
    }).execute();
    await db.insertInto('config_webhook').values({
      empresa_id: empresa, provedor: 'bling', integracao_id: integracao,
      url: 'https://wms.example.test/api/webhooks/bling', segredo: '',
    }).execute();
    fila = createQueues(redis!, true);
    app.setErrorHandler((error, _req, reply) => error instanceof ApiError
      ? reply.code(error.statusCode).send({ code: error.code })
      : reply.send(error));
    registerWebhooks(app, { db, queues: fila.queues, env: { CREDENTIALS_ENCRYPTION_KEY: key } } as Resources);
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await fila?.close();
    await db.destroy();
  });

  it('nega assinatura inválida e cadastra apenas uma entrega válida com reenvio concorrente', async () => {
    const eventId = randomUUID();
    const payload = JSON.stringify({
      eventId, companyId, version: 'v1', event: 'product.updated', date: new Date().toISOString(),
      data: { id: 1092837 },
    });
    const post = (signature: string) => app.inject({
      method: 'POST', url: '/api/webhooks/bling', payload,
      headers: { 'content-type': 'application/json', 'x-bling-signature-256': signature },
    });

    expect((await post('sha256=' + '0'.repeat(64))).statusCode).toBe(401);
    const hmac = 'sha256=' + createHmac('sha256', segredo).update(payload).digest('hex');
    const respostas = await Promise.all([post(hmac), post(hmac)]);
    expect(respostas.map((r) => r.statusCode)).toEqual([202, 202]);
    const registros = await db.selectFrom('webhook_events').selectAll().where('event_id', '=', eventId).execute();
    expect(registros).toHaveLength(1);
    expect(registros[0]?.empresa_id).toBe(empresa);
    const job = await fila.queues['wms-webhook-bling'].getJob(eventId);
    expect(job?.data).toMatchObject({ eventId, integracaoId: integracao, empresaId: empresa });
  });
});
