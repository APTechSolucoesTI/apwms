import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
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
const produtoId = '40000000-0000-4000-8000-000000000001';
const operadorId = '50000000-0000-4000-8000-000000000001';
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

    const migrations = new URL('../../../../packages/db/migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
      await sql.raw(await readFile(new URL(file, migrations), 'utf8')).execute(db);
    }
    await db.insertInto('empresas').values([
      { id: empresaId, nome: 'Empresa A', slug: 'empresa-a' },
      { id: outraEmpresaId, nome: 'Empresa B', slug: 'empresa-b' },
    ]).execute();
    await db.insertInto('usuarios').values({ id: operadorId, nome: 'Operador', email: 'coletor-wms@example.test', senha_hash: 'somente-teste' }).execute();
    await db.insertInto('produtos').values({ id: produtoId, empresa_id: empresaId, codigo: 'TESTE-P', nome: 'Teste' }).execute();
    await db.insertInto('produto_localizacoes').values({ empresa_id: empresaId, produto_id: produtoId, localizacao: 'A01' }).execute();

    app.addHook('preHandler', (req, _reply, done) => {
      req.ctx = {
        empresaId: req.headers['x-test-company'] === 'outra' ? outraEmpresaId : empresaId,
        papel: 'admin',
        userId: operadorId,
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
    await db.deleteFrom('auditoria').execute();
    await db.insertInto('remessas_full').values({
      id: remessaId, empresa_id: empresaId, id_remessa_ml: 'TESTE-1',
    }).execute();
    await db.insertInto('remessa_itens').values({
      id: itemId, remessa_id: remessaId, produto_id: produtoId, sku: 'TESTE-P', qtd_solicitada: 2, qtd_confirmada: 2,
    }).execute();
  });

  async function bipar(dados: Record<string, unknown> = {}) {
    const { atualizado_em } = await db.selectFrom('remessa_itens').select('atualizado_em').where('id', '=', itemId).executeTakeFirstOrThrow();
    return app.inject({ method: 'POST', url: itemUrl + '/conferir',
      payload: { ok: true, codigo: `WMS-P:${produtoId}`, localizacao: 'A01', etapa: 'separar', operacaoId: randomUUID(), atualizadoEm: atualizado_em.toISOString(), ...dados } });
  }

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

  it('rejeita confirmações concorrentes de uma versão e mantém novas leituras possíveis', async () => {
    const { atualizado_em } = await db.selectFrom('remessa_itens').select('atualizado_em').where('id', '=', itemId).executeTakeFirstOrThrow();
    const dados = { atualizadoEm: atualizado_em.toISOString() };
    const respostas = await Promise.all([bipar(dados), bipar(dados), bipar(dados)]);
    expect(respostas.map((resposta) => resposta.statusCode).sort()).toEqual([200, 409, 409]);
    expect((await bipar()).statusCode).toBe(200);
    const saldo = await db.selectFrom('remessa_itens').select(['qtd_coletada', 'status_item']).executeTakeFirstOrThrow();
    expect(Number(saldo.qtd_coletada)).toBe(2);
    expect(saldo.status_item).toBe('conferido');
  });

  it('permite reconferir uma quantidade completa após registrar um erro', async () => {
    await db.updateTable('remessa_itens').set({ qtd_coletada: 2, status_item: 'conferido' }).execute();
    const erro = await app.inject({ method: 'POST', url: itemUrl + '/conferir', payload: { ok: false } });
    expect(erro.json().item.status_item).toBe('erro');

    const resposta = await bipar({ etapa: 'conferir' });

    expect(resposta.statusCode).toBe(200);
    expect(resposta.json().item.status_item).toBe('conferido');
    expect(Number(resposta.json().item.qtd_coletada)).toBe(2);
  });

  it('registra a observação com a quantidade e a remessa na mesma conferência', async () => {
    const resposta = await bipar({ observacao: '  Bobina medida e identificada.  ' });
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
