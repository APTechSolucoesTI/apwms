import { randomBytes, randomUUID } from 'node:crypto';
import { createDb, createQueues, encryptSecret, migrate } from '@wms/db';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WorkerContext } from '../../src/context.js';
import { handleSyncBling } from '../../src/handlers/sync-bling.js';
import { handleWebhookBling, recuperarWebhooksBling } from '../../src/handlers/webhook-bling.js';

const database = process.env.WMS_WEBHOOK_TEST_DATABASE_URL;
const redis = process.env.WMS_TEST_REDIS_URL;

describe.skipIf(!database || !redis)('entrega durável de webhook Bling', () => {
  const db = createDb(database ?? '');
  const empresaId = randomUUID();
  const integracaoId = randomUUID();
  const secret = randomBytes(32).toString('base64');
  let fila: ReturnType<typeof createQueues>;
  let ctx: WorkerContext;

  beforeAll(async () => {
    if ([database!, redis!].some((url) => new URL(url).hostname !== '127.0.0.1')) {
      throw new Error('Use PostgreSQL e Redis locais e descartáveis.');
    }
    await migrate(database!);
    await db.insertInto('empresas').values({ id: empresaId, nome: 'Teste entrega webhook', slug: empresaId }).execute();
    await db.insertInto('integracao_bling').values({
      id: integracaoId, empresa_id: empresaId, client_id: 'teste', empresa_bling_id: randomUUID(),
      encrypted_access_token: encryptSecret('token-local-teste', secret),
    }).execute();
    fila = createQueues(redis!, true, 'wms-teste-webhook-worker-' + randomUUID());
    ctx = {
      db, redis: fila.connection, queues: fila.queues,
      env: { BLING_REQUESTS_ENABLED: true, CREDENTIALS_ENCRYPTION_KEY: secret },
      io: { to: () => ({ emit: vi.fn() }) },
      log: pino({ level: 'silent' }),
    } as unknown as WorkerContext;
  }, 30_000);

  afterAll(async () => {
    await db.deleteFrom('empresas').where('id', '=', empresaId).execute();
    await fila?.queues['wms-sync-bling'].obliterate();
    await fila?.close();
    await db.destroy();
  });
  afterEach(() => { vi.restoreAllMocks(); });

  async function recebimento(event: string, payload: Record<string, unknown>) {
    return db.insertInto('webhook_events').values({
      empresa_id: empresaId, integracao_id: integracaoId, provedor: 'bling', event_id: randomUUID(), event, payload,
    }).returning('id').executeTakeFirstOrThrow();
  }

  function registro(id: string) {
    return db.selectFrom('webhook_events').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  }

  function jobDe(id: string) {
    return fila.queues['wms-sync-bling'].getJob('bling-event-' + id);
  }

  it('mantém a entrega pendente ao encaminhar e mantém um job por recebimento', async () => {
    const eventId = randomUUID();
    const payload = { id: 12345678 };
    const receipt = await db.insertInto('webhook_events').values({
      empresa_id: empresaId, provedor: 'bling', event_id: eventId, event: 'product.deleted', payload,
    }).returning('id').executeTakeFirstOrThrow();

    const jobLegado = { data: { eventId, event: 'product.deleted', data: payload, empresaId, integracaoId } };
    await handleWebhookBling(ctx, jobLegado);
    const row = await registro(receipt.id);
    expect(row.processado_em).toBeNull();
    expect(row).toMatchObject({ encaminhado_em: expect.any(Date), tentativas: 0 });
    const job = await jobDe(receipt.id);
    expect(job?.data).toMatchObject({ webhookId: receipt.id, empresaId, integracaoId, produtoBlingId: 12345678, verificarExclusao: true });
  });

  it('reconstitui jobs ausentes antes e depois do encaminhamento e limita as tentativas após novas perdas', async () => {
    const primeiro = await recebimento('product.created', { id: 12345678 });
    const segundo = await recebimento('product.updated', { id: 12345678 });
    expect(await jobDe(primeiro.id)).toBeUndefined();
    await recuperarWebhooksBling(ctx);
    expect(await jobDe(primeiro.id)).toBeDefined();
    expect(await jobDe(segundo.id)).toBeDefined();
    const segundoJob = (await jobDe(segundo.id))!;
    await fila.connection.lrem(fila.queues['wms-sync-bling'].toKey('wait'), 0, segundoJob.id!);
    expect(await segundoJob.getState()).toBe('unknown');
    await recuperarWebhooksBling(ctx);
    expect(await (await jobDe(segundo.id))?.getState()).toBe('waiting');
    const primeiraEntrega = await registro(primeiro.id);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}, { status: 503 }));

    for (let tentativa = 1; tentativa <= 3; tentativa++) {
      const job = await jobDe(primeiro.id);
      expect(job?.data.webhookId).toBe(primeiro.id);
      await expect(handleSyncBling(ctx, job!)).rejects.toThrow();
      expect(await registro(primeiro.id)).toMatchObject({
        processado_em: null, encaminhado_em: primeiraEntrega.encaminhado_em, erro: expect.any(String), tentativas: tentativa,
        falhou_em: tentativa === 3 ? expect.any(Date) : null,
      });
      await job!.remove();
      await recuperarWebhooksBling(ctx);
    }

    expect(await jobDe(primeiro.id)).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  }, 15_000);

  it('preserva o produto em deleção atrasada e mantém seu ID e posição após confirmar o 404', async () => {
    const blingId = 45678901;
    const produto = await db.insertInto('produtos').values({
      empresa_id: empresaId, integracao_id: integracaoId, id_bling: blingId, codigo: 'LEG-1', nome: 'Original', localizacao_wms: 'P-01',
    }).returning('id').executeTakeFirstOrThrow();
    let existe = true;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada) => {
      const url = new URL(String(entrada));
      if (url.pathname.endsWith(`/produtos/${blingId}`)) {
        return existe
          ? Response.json({ data: { id: blingId, nome: 'Atual', tipo: 'P', situacao: 'A', formato: 'S' } })
          : Response.json({ error: { type: 'NOT_FOUND' } }, { status: 404 });
      }
      expect(url.pathname).toBe('/Api/v3/estoques/saldos');
      return Response.json({ data: [] });
    });
    const getProduto = () => db.selectFrom('produtos').selectAll().where('id', '=', produto.id).executeTakeFirstOrThrow();
    const aplicar = async (event: string) => {
      const receipt = await recebimento(event, { id: blingId });
      await handleWebhookBling(ctx, { data: { receiptId: receipt.id } });
      const job = await jobDe(receipt.id);
      await handleSyncBling(ctx, job!);
      expect(await registro(receipt.id)).toMatchObject({ processado_em: expect.any(Date), falhou_em: null });
    };

    await aplicar('product.deleted');
    expect(await getProduto()).toMatchObject({ situacao: 'A', excluido_bling_em: null, nome: 'Atual', localizacao_wms: 'P-01' });
    existe = false;
    await aplicar('product.deleted');
    const confirmado = await getProduto();
    expect(confirmado).toMatchObject({ situacao: 'I', excluido_bling_em: expect.any(Date), localizacao_wms: 'P-01' });
    await aplicar('product.updated');
    expect((await getProduto()).excluido_bling_em).toEqual(confirmado.excluido_bling_em);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  }, 12_000);

  it('consulta saldo virtual e dos vínculos conhecidos, mantendo saldos locais se o resultado for incompleto', async () => {
    const raizBling = 1111111;
    const filhoBling = 2222222;
    const [raiz, filho] = await db.insertInto('produtos').values([
      { empresa_id: empresaId, integracao_id: integracaoId, id_bling: raizBling, codigo: 'PAI', nome: 'Kit', saldo_virtual: 20 },
      { empresa_id: empresaId, integracao_id: integracaoId, id_bling: filhoBling, codigo: 'FILHO', nome: 'Item', saldo_virtual: 30 },
    ]).returning('id').execute();
    await db.insertInto('produto_composicoes').values({ produto_pai_id: raiz!.id, componente_id: filho!.id, tipo_estoque: 'V' }).execute();
    const receipt = await recebimento('virtual_stock.updated', {
      produto: { id: raizBling }, vinculoComplexo: true, saldoFisicoTotal: 104, saldoVirtualTotal: 100, depositos: [],
    });
    let completo = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada) => {
      const url = new URL(String(entrada));
      expect(url.pathname).toBe('/Api/v3/estoques/saldos');
      expect(url.searchParams.getAll('idsProdutos[]')).toEqual([String(raizBling), String(filhoBling)]);
      return Response.json({ data: [
        { produto: { id: raizBling }, saldoFisicoTotal: 14, saldoVirtualTotal: 12 },
        ...(completo ? [{ produto: { id: filhoBling }, saldoFisicoTotal: 27, saldoVirtualTotal: 22 }] : []),
      ] });
    });
    await handleWebhookBling(ctx, { data: { receiptId: receipt.id } });
    const job = await jobDe(receipt.id);
    await expect(handleSyncBling(ctx, job!)).rejects.toThrow();
    const saldos = async () => (await db.selectFrom('produtos').select('saldo_virtual')
      .where('id', 'in', [raiz!.id, filho!.id]).orderBy('id_bling').execute()).map((row) => Number(row.saldo_virtual));
    expect(await saldos()).toEqual([20, 30]);
    completo = true;
    await handleSyncBling(ctx, job!);
    expect(await saldos()).toEqual([12, 22]);
    expect(await registro(receipt.id)).toMatchObject({ processado_em: expect.any(Date), tentativas: 2 });
  }, 12_000);

  it('saldos de um lançamento excluído são atualizados e o produto permanece ativo', async () => {
    const id = 3333333;
    const receipt = await recebimento('stock.deleted', {
      produto: { id }, deposito: { id: 1, saldoFisico: 0, saldoVirtual: 0 },
      saldoFisicoTotal: 0, saldoVirtualTotal: 0,
    });
    let consultasProduto = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada) => {
      const url = new URL(String(entrada));
      if (url.pathname.endsWith(`/produtos/${id}`)) {
        consultasProduto += 1;
        if (consultasProduto === 1) return new Response(null, { status: 404 });
        return Response.json({ data: { id, nome: 'Produto sem criação local', tipo: 'P', situacao: 'A', formato: 'S' } });
      }
      expect(url.pathname).toBe('/Api/v3/estoques/saldos');
      return Response.json({ data: [{ produto: { id }, saldoFisicoTotal: 42, saldoVirtualTotal: 8 }] });
    });
    await handleWebhookBling(ctx, { data: { receiptId: receipt.id } });
    const job = await jobDe(receipt.id);
    expect(job?.data).toMatchObject({ modo: 'saldo', verificarExclusao: false });
    await expect(handleSyncBling(ctx, job!)).rejects.toMatchObject({ statusCode: 404 });
    expect(await registro(receipt.id)).toMatchObject({ processado_em: null, falhou_em: null, tentativas: 1 });
    await handleSyncBling(ctx, job!);
    const produto = await db.selectFrom('produtos').selectAll().where('empresa_id', '=', empresaId)
      .where('integracao_id', '=', integracaoId).where('id_bling', '=', id).executeTakeFirstOrThrow();
    expect(consultasProduto).toBe(2);
    expect(produto).toMatchObject({ situacao: 'A', excluido_bling_em: null });
    expect(Number(produto.saldo_fisico)).toBe(42);
    expect(Number(produto.saldo_virtual)).toBe(8);
    expect(await registro(receipt.id)).toMatchObject({ processado_em: expect.any(Date), falhou_em: null });
  }, 12_000);

  it('importa a estrutura conhecida antes dos saldos de um kit virtual recém-criado', async () => {
    const kit = 4444444;
    const componente = 4444445;
    await db.insertInto('produtos').values({
      empresa_id: empresaId, integracao_id: integracaoId, id_bling: componente, codigo: 'COMP-NOVO', nome: 'Componente',
    }).execute();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada) => {
      const url = new URL(String(entrada));
      if (url.pathname === `/Api/v3/produtos/${kit}`) {
        return Response.json({ data: {
          id: kit, nome: 'Kit virtual novo', tipo: 'P', situacao: 'A', formato: 'E',
          estrutura: { tipoEstoque: 'V', lancamentoEstoque: 'A', componentes: [{ produto: { id: componente }, quantidade: 1 }] },
        } });
      }
      expect(url.pathname).toBe('/Api/v3/estoques/saldos');
      expect(url.searchParams.getAll('idsProdutos[]')).toEqual([String(kit), String(componente)]);
      return Response.json({ data: [kit, componente].map((id) => ({ produto: { id }, saldoFisicoTotal: 5, saldoVirtualTotal: 5 })) });
    });
    const receipt = await recebimento('virtual_stock.updated', { produto: { id: kit }, vinculoComplexo: true });
    await handleWebhookBling(ctx, { data: { receiptId: receipt.id } });
    await handleSyncBling(ctx, (await jobDe(receipt.id))!);
    expect(await registro(receipt.id)).toMatchObject({ processado_em: expect.any(Date), tentativas: 1 });
  }, 12_000);

  it('usa o vínculo de fornecedor conhecido e trata a exclusão sem identificação como terminal', async () => {
    const criado = await recebimento('product_supplier.created', { id: 1234567, produto: { id: 2222222 }, precoCusto: 3.9 });
    const excluido = await recebimento('product_supplier.deleted', { id: 1234567 });
    const desconhecido = await recebimento('product_supplier.deleted', { id: 9876543 });
    for (const receipt of [criado, excluido, desconhecido]) {
      await handleWebhookBling(ctx, { data: { receiptId: receipt.id } });
    }
    const esperado = { modo: 'produto', produtoBlingId: 2222222, verificarExclusao: false };
    expect((await jobDe(criado.id))?.data).toMatchObject(esperado);
    expect((await jobDe(excluido.id))?.data).toMatchObject(esperado);
    expect(await jobDe(desconhecido.id)).toBeUndefined();
    expect(await registro(desconhecido.id)).toMatchObject({ processado_em: null, falhou_em: expect.any(Date) });
  }, 12_000);
});
