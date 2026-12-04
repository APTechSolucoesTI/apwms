import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createDb, sql } from '@wms/db';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type RequestContext } from '../../src/authz/context.js';
import { registerSeparacao } from '../../src/modules/separacao.js';
import type { Resources } from '../../src/modules/resources.js';

const empresaId = '10000000-0000-4000-8000-000000000001';
const outraEmpresaId = '10000000-0000-4000-8000-000000000002';
const remessaId = '20000000-0000-4000-8000-000000000001';
const itemId = '30000000-0000-4000-8000-000000000001';
const remessaUrl = '/api/separacao/remessa/' + remessaId;
const itemUrl = '/api/separacao/item/' + itemId;
const schema = 'separacao_' + randomUUID().replaceAll('-', '');
const url = process.env.WMS_SEPARACAO_TEST_DATABASE_URL;

describe.skipIf(!url)('proteções nas rotas de separação', () => {
  let db: Resources['db'];
  let adminDb: Resources['db'];
  const app = Fastify();
  const add = vi.fn(async () => undefined);
  const emit = vi.fn();

  beforeAll(async () => {
    const isolated = new URL(url!);
    const hostname = isolated.hostname;
    if (!['127.0.0.1', 'localhost'].includes(hostname)) {
      throw new Error('Use um PostgreSQL local dedicado ao teste.');
    }
    adminDb = createDb(isolated.toString());
    await sql`create schema ${sql.id(schema)}`.execute(adminDb);
    isolated.searchParams.set('options', '-csearch_path=' + schema);
    db = createDb(isolated.toString());

    const migrations = ['0001_base.sql', '0002_wms_full.sql', '0022_full_importacao_zpl.sql'];
    for (const file of migrations) {
      const path = new URL('../../../../packages/db/migrations/' + file, import.meta.url);
      await sql.raw(await readFile(path, 'utf8')).execute(db);
    }
    await db.insertInto('empresas').values([
      { id: empresaId, nome: 'Empresa A', slug: 'empresa-a' },
      { id: outraEmpresaId, nome: 'Empresa B', slug: 'empresa-b' },
    ]).execute();

    app.addHook('preHandler', (req, _reply, done) => {
      req.ctx = {
        empresaId: req.headers['x-test-company'] === 'outra' ? outraEmpresaId : empresaId,
        papel: 'admin',
      } as RequestContext;
      done();
    });
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof ApiError) {
        return reply.code(error.statusCode).send({ code: error.code });
      }
      return reply.send(error);
    });
    registerSeparacao(app, {
      db,
      queues: { 'wms-separacao': { add } },
      io: { to: () => ({ emit }) },
    } as unknown as Resources);
  });

  beforeEach(async () => {
    add.mockClear();
    emit.mockClear();
    await db.deleteFrom('remessas_full').execute();
    await db.insertInto('remessas_full').values({
      id: remessaId, empresa_id: empresaId, id_remessa_ml: 'TESTE-1',
    }).execute();
    await db.insertInto('remessa_itens').values({
      id: itemId, remessa_id: remessaId, qtd_solicitada: 2, qtd_confirmada: 2,
    }).execute();
  });

  afterAll(async () => {
    await app.close();
    if (db) await db.destroy();
    if (adminDb) {
      await sql`drop schema if exists ${sql.id(schema)} cascade`.execute(adminDb);
      await adminDb.destroy();
    }
  });

  it.each([
    ['GET', remessaUrl + '/itens', undefined],
    ['POST', itemUrl + '/conferir', { ok: true }],
    ['POST', itemUrl + '/voltar', { qtd_coletada: 0 }],
    ['POST', remessaUrl + '/conferir-final', { nf_numero: 'NF-1' }],
    ['POST', remessaUrl + '/concluir', undefined],
  ] as const)('retorna 404 ao acessar outra empresa via %s %s', async (method, target, payload) => {
    const response = await app.inject({
      method, url: target, headers: { 'x-test-company': 'outra' }, ...(payload ? { payload } : {}),
    });
    expect(response.statusCode).toBe(404);
  });

  it('aceita a conferência da empresa dona sem agendar baixa externa', async () => {
    await db.updateTable('remessa_itens').set({ qtd_coletada: 2, status_item: 'conferido' }).execute();

    const response = await app.inject({
      method: 'POST', url: remessaUrl + '/conferir-final', payload: { nf_numero: 'NF-1' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().remessa).toMatchObject({ status_wms: 'conferido', nf_numero: 'NF-1' });
    expect(add).not.toHaveBeenCalled();
  });

  it('mantém a remessa em aberto se a conferência não informar a NF', async () => {
    await db.updateTable('remessa_itens').set({ qtd_coletada: 2, status_item: 'conferido' }).execute();
    const response = await app.inject({ method: 'POST', url: remessaUrl + '/conferir-final', payload: {} });
    expect(response.statusCode).toBe(409);
    expect(add).not.toHaveBeenCalled();
  });

  it('mantém a remessa em aberto quando a lista não contém itens', async () => {
    await db.deleteFrom('remessa_itens').execute();
    const response = await app.inject({
      method: 'POST', url: remessaUrl + '/conferir-final', payload: { nf_numero: 'NF-1' },
    });
    expect(response.statusCode).toBe(409);
  });

  it('mantém a remessa em aberto após desfazer a conferência de um item', async () => {
    await db.updateTable('remessa_itens').set({ qtd_coletada: 2, status_item: 'pendente' }).execute();
    const response = await app.inject({
      method: 'POST', url: remessaUrl + '/conferir-final', payload: { nf_numero: 'NF-1' },
    });
    expect(response.statusCode).toBe(409);
  });

  it('aplica dois incrementos concorrentes e rejeita o excesso', async () => {
    const conferir = () => app.inject({ method: 'POST', url: itemUrl + '/conferir', payload: { ok: true } });
    const respostas = await Promise.all([conferir(), conferir(), conferir()]);

    expect(respostas.map((resposta) => resposta.statusCode).sort()).toEqual([200, 200, 409]);
    const saldo = await db.selectFrom('remessa_itens').select(['qtd_coletada', 'status_item']).executeTakeFirstOrThrow();
    expect(Number(saldo.qtd_coletada)).toBe(2);
    expect(saldo.status_item).toBe('conferido');
  });

  it('permite reconferir uma quantidade completa após registrar um erro', async () => {
    await db.updateTable('remessa_itens').set({ qtd_coletada: 2, status_item: 'conferido' }).execute();
    const erro = await app.inject({ method: 'POST', url: itemUrl + '/conferir', payload: { ok: false } });
    expect(erro.json().item.status_item).toBe('erro');

    const resposta = await app.inject({ method: 'POST', url: itemUrl + '/conferir', payload: { ok: true } });

    expect(resposta.statusCode).toBe(200);
    expect(resposta.json().item.status_item).toBe('conferido');
    expect(Number(resposta.json().item.qtd_coletada)).toBe(2);
  });

  it('registra a observação com a quantidade e a remessa na mesma conferência', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: itemUrl + '/conferir',
      payload: { ok: true, qtd_coletada: 1, observacao: '  Bobina medida e identificada.  ' },
    });
    expect(resposta.statusCode).toBe(200);
    const registro = await db.selectFrom('auditoria')
      .select(['empresa_id', 'acao', 'entidade_id', 'metadados'])
      .where('entidade_id', '=', itemId).executeTakeFirstOrThrow();
    expect(registro).toMatchObject({
      empresa_id: empresaId,
      acao: 'separacao.item.observacao',
      metadados: { remessa_id: remessaId, observacao: 'Bobina medida e identificada.', qtd_coletada: 1 },
    });
  });

  it('recusa alterar a coleta após concluir a remessa', async () => {
    await db.updateTable('remessas_full').set({ status_wms: 'concluido' }).execute();
    const response = await app.inject({ method: 'POST', url: itemUrl + '/conferir', payload: { ok: true } });
    expect(response.statusCode).toBe(409);
  });

  it('recusa concluir uma remessa legada marcada como conferida com itens pendentes', async () => {
    await db.updateTable('remessas_full').set({ status_wms: 'conferido', nf_numero: 'NF-1' }).execute();
    const response = await app.inject({ method: 'POST', url: remessaUrl + '/concluir' });
    expect(response.statusCode).toBe(409);
  });
});
