import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { BlingThrottleError, createDb, createQueues, encryptSecret, migrate } from '@wms/db';
import { Worker } from 'bullmq';
import Fastify from 'fastify';
import { Redis } from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/authz/context.js';
import { registerWebhooks } from '../../src/modules/webhooks.js';
import type { Resources } from '../../src/modules/resources.js';
import type { WorkerContext } from '../../../worker/src/context.js';
import { handleSyncBling } from '../../../worker/src/handlers/sync-bling.js';
import { handleWebhookBling } from '../../../worker/src/handlers/webhook-bling.js';

const database = process.env.WMS_CATALOG_TEST_DATABASE_URL;
const redis = process.env.WMS_TEST_REDIS_URL;

describe.skipIf(!database || !redis)('recebimento Bling com PostgreSQL e BullMQ', () => {
  const db = createDb(database ?? '');
  const empresa = randomUUID();
  const integracao = randomUUID();
  const companyId = 'teste-' + randomUUID();
  const segredo = 'somente-teste-local';
  const key = randomBytes(32).toString('base64');
  const prefix = 'wms-teste-webhook-api-' + randomUUID();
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
      encrypted_access_token: encryptSecret('token-teste', key),
    }).execute();
    await db.insertInto('config_webhook').values({
      empresa_id: empresa, provedor: 'bling', integracao_id: integracao,
      url: 'https://wms.example.test/api/webhooks/bling', segredo: '',
    }).execute();
    fila = createQueues(redis!, true, prefix);
    app.setErrorHandler((error, _req, reply) => error instanceof ApiError
      ? reply.code(error.statusCode).send({ code: error.code })
      : reply.send(error));
    registerWebhooks(app, { db, queues: fila.queues, env: { CREDENTIALS_ENCRYPTION_KEY: key } } as Resources);
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await db.deleteFrom('empresas').where('id', '=', empresa).execute();
    if (fila) {
      await Promise.all([
        fila.queues['wms-webhook-bling'].obliterate(),
        fila.queues['wms-sync-bling'].obliterate(),
      ]);
    }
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
    await vi.waitFor(async () => {
      const job = await fila.queues['wms-webhook-bling'].getJob(registros[0]!.id);
      expect(job?.data).toEqual({ receiptId: registros[0]!.id });
    }, { timeout: 3000 });
  });

  it('confirma o recebimento durável mesmo com Redis indisponível e aceita o reenvio', async () => {
    const eventId = randomUUID();
    const payload = JSON.stringify({
      eventId, companyId, version: 'v1', event: 'virtual_stock.updated', date: new Date().toISOString(),
      data: { produto: { id: 1092837 }, vinculoComplexo: true, depositos: [] },
    });
    const signature = 'sha256=' + createHmac('sha256', segredo).update(payload).digest('hex');
    const post = () => app.inject({
      method: 'POST', url: '/api/webhooks/bling', payload,
      headers: { 'content-type': 'application/json', 'x-bling-signature-256': signature },
    });
    await db.updateTable('config_webhook').set({ eventos: ['stock.updated'] })
      .where('integracao_id', '=', integracao).execute();
    let falharPublicacao!: (error: Error) => void;
    const publicacaoPendente = new Promise<never>((_resolve, reject) => { falharPublicacao = reject; });
    const publicar = vi.spyOn(fila.queues['wms-webhook-bling'], 'add').mockReturnValueOnce(publicacaoPendente);
    try {
      expect((await post()).json()).toMatchObject({ ok: true, received: true, duplicado: false });
      falharPublicacao(new Error('Redis indisponível'));
      expect((await post()).json()).toMatchObject({ ok: true, received: true, duplicado: true });
      const registrado = await db.selectFrom('webhook_events').selectAll()
        .where('event_id', '=', eventId).executeTakeFirstOrThrow();
      expect(registrado).toMatchObject({ integracao_id: integracao, processado_em: null });
      await vi.waitFor(async () => {
        expect(await fila.queues['wms-webhook-bling'].getJob(registrado.id)).toBeDefined();
      }, { timeout: 3000 });
    } finally {
      publicar.mockRestore();
    }
  });

  it('confirma evento fora do catálogo sem gravar recebimento nem entrar na fila', async () => {
    const eventId = randomUUID();
    const payload = JSON.stringify({
      eventId, companyId, version: 'v1', event: 'invoice.created', date: new Date().toISOString(), data: { id: 12345 },
    });
    const signature = 'sha256=' + createHmac('sha256', segredo).update(payload).digest('hex');
    await db.updateTable('config_webhook').set({ eventos: [] }).where('integracao_id', '=', integracao).execute();
    const resposta = await app.inject({
      method: 'POST', url: '/api/webhooks/bling', payload,
      headers: { 'content-type': 'application/json', 'x-bling-signature-256': signature },
    });
    expect(resposta.statusCode).toBe(202);
    expect(resposta.json()).toEqual({ ok: true, ignorado: true });
    expect(await db.selectFrom('webhook_events').select('id').where('event_id', '=', eventId).executeTakeFirst()).toBeUndefined();
  });

  it('entrega o payload oficial de produto pelo Fastify e BullMQ e espera o retry de HTTP 429', async () => {
    const eventId = '01945027-150e-72b4-e7cf-4943a042cd9c';
    const produtoId = 12345678;
    const payload = JSON.stringify({
      eventId, companyId, version: 'v1', event: 'product.updated', date: '2025-01-10T12:18:46Z',
      data: { id: produtoId, nome: 'Nome de um evento antigo', codigo: 'COD-4587', tipo: 'P', situacao: 'A', formato: 'S' },
    });
    const assinatura = 'sha256=' + createHmac('sha256', segredo).update(payload).digest('hex');
    const resposta = await app.inject({
      method: 'POST', url: '/api/webhooks/bling', payload,
      headers: { 'content-type': 'application/json', 'x-bling-signature-256': assinatura },
    });
    expect(resposta.statusCode).toBe(202);
    const getReceipt = () => db.selectFrom('webhook_events').selectAll().where('event_id', '=', eventId).executeTakeFirstOrThrow();
    const receipt = await getReceipt();
    const ctx = {
      db, redis: fila.connection, queues: fila.queues,
      env: { BLING_REQUESTS_ENABLED: true, CREDENTIALS_ENCRYPTION_KEY: key },
      io: { to: () => ({ emit: vi.fn() }) }, log: pino({ level: 'silent' }),
    } as unknown as WorkerContext;
    let produtosConsultados = 0;
    let espera: number | undefined;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada) => {
      const url = new URL(String(entrada));
      expect(url.hostname).toBe('api.bling.com.br');
      if (url.pathname.endsWith(`/produtos/${produtoId}`)) {
        produtosConsultados += 1;
        if (produtosConsultados === 1) {
          return Response.json({ error: { period: 'second' } }, { status: 429, headers: { 'retry-after': '1' } });
        }
        return Response.json({ data: { ...JSON.parse(payload).data, nome: 'Nome atual da API' } });
      }
      expect(url.pathname).toBe('/Api/v3/estoques/saldos');
      return Response.json({ data: [{ produto: { id: produtoId }, saldoFisicoTotal: 45, saldoVirtualTotal: 20 }] });
    });
    const connection = new Redis(redis!, { maxRetriesPerRequest: null });
    const workers = [
      new Worker('wms-webhook-bling', (job) => job.data.receiptId === receipt.id ? handleWebhookBling(ctx, job) : Promise.resolve(), {
        connection, prefix,
      }),
      new Worker('wms-sync-bling', (job) => job.data.webhookId === receipt.id ? handleSyncBling(ctx, job) : Promise.resolve(), {
        connection, prefix,
        settings: { backoffStrategy: (_tentativa, _tipo, error) => {
          espera = error instanceof BlingThrottleError ? error.retryAfterMs : undefined;
          return espera ?? -1;
        } },
      }),
    ];
    try {
      await vi.waitFor(async () => {
        const registro = await getReceipt();
        expect(registro).toMatchObject({ encaminhado_em: expect.any(Date), erro: expect.any(String), tentativas: 1, processado_em: null, falhou_em: null });
        expect(espera).toBe(1000);
      }, { timeout: 3000 });
      await vi.waitFor(async () => {
        expect(await getReceipt()).toMatchObject({ processado_em: expect.any(Date), falhou_em: null, erro: null, tentativas: 2 });
      }, { timeout: 6000 });
      const produto = await db.selectFrom('produtos').select(['nome', 'saldo_virtual'])
        .where('empresa_id', '=', empresa).where('integracao_id', '=', integracao).where('id_bling', '=', produtoId)
        .executeTakeFirstOrThrow();
      expect(produto.nome).toBe('Nome atual da API');
      expect(Number(produto.saldo_virtual)).toBe(20);
      expect(produtosConsultados).toBe(2);
    } finally {
      await Promise.all(workers.map((worker) => worker.close()));
      await connection.quit();
      fetchMock.mockRestore();
    }
  }, 25_000);
});
