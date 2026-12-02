import { randomUUID } from 'node:crypto';
import { createDb, migrate } from '@wms/db';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, type RequestContext } from '../../src/authz/context.js';
import { registerEstoque } from '../../src/modules/estoque.js';
import { registerBling } from '../../src/modules/bling.js';
import type { Resources } from '../../src/modules/resources.js';

const url = process.env.WMS_CATALOG_TEST_DATABASE_URL;

describe.skipIf(!url)('endereçamento físico no PostgreSQL', () => {
  const empresa = randomUUID();
  const outra = randomUUID();
  const app = Fastify();
  const db = createDb(url ?? '');

  beforeAll(async () => {
    if (new URL(url!).hostname !== '127.0.0.1') throw new Error('Use um banco descartável em loopback.');
    await migrate(url!);
    await db.insertInto('empresas').values([empresa, outra].map((id) => ({ id, nome: 'Estoque teste', slug: id }))).execute();
    app.addHook('preHandler', async (req) => {
      req.ctx = { empresaId: req.headers['x-outra'] ? outra : empresa, papel: req.headers['x-leitura'] ? 'operador' : 'admin' } as RequestContext;
    });
    app.setErrorHandler((error, _req, reply) =>
      error instanceof ApiError ? reply.code(error.statusCode).send({ code: error.code }) : reply.send(error),
    );
    registerEstoque(app, db);
    registerBling(app, { db } as Resources);
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await db.destroy();
  });

  it('protege a hierarquia e mantém a etiqueta física original pesquisável', async () => {
    const raiz = await app.inject({ method: 'POST', url: '/api/estoque/locais', payload: { nome: 'Galpão 01', tipo: 'Galpão' } });
    expect(raiz.statusCode).toBe(201);
    const parent = raiz.json().local.id as string;
    const area = await app.inject({ method: 'POST', url: '/api/estoque/locais', payload: { nome: 'Corredor A', tipo: 'Corredor', parent_id: parent } });
    expect(area.statusCode).toBe(201);
    const local_id = area.json().local.id as string;
    const ciclo = await app.inject({ method: 'PATCH', url: '/api/estoque/locais/' + parent, payload: { parent_id: local_id } });
    expect(ciclo.statusCode).toBe(409);
    const payload = { local_id, codigo: 'A-01', nome: 'Separação', etiqueta: 'ETQ00123', ordem_coleta: 11 };
    const criado = await app.inject({ method: 'POST', url: '/api/estoque/bins', payload });
    expect(criado.statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: '/api/estoque/bins', headers: { 'x-outra': '1' }, payload })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/estoque/bins', payload: { ...payload, codigo: 'B-01' } })).statusCode).toBe(409);
    const encontrado = await app.inject('/api/estoque/bins?search=ETQ00123');
    expect(encontrado.json()).toMatchObject({ total: 1, bins: [{ etiqueta: 'ETQ00123', codigo: 'A-01' }] });
    const isolado = await app.inject({ url: '/api/estoque/bins', headers: { 'x-outra': '1' } });
    expect(isolado.json().total).toBe(0);
    expect((await app.inject({ method: 'POST', url: '/api/estoque/bins', headers: { 'x-leitura': '1' }, payload })).statusCode).toBe(403);
  });

  it('mantém o saldo de depósito separado do saldo físico de um BIN', async () => {
    const p = await db.insertInto('produtos').values({
      empresa_id: empresa, codigo: 'NAD-01', nome: 'Teste de saldo', saldo_fisico: 25, saldo_virtual: 0,
    }).returning('id').executeTakeFirstOrThrow();
    const local = await db.insertInto('estoque_locais').values({
      empresa_id: empresa, nome: 'Galpão saldo', tipo: 'Galpão',
    }).returning('id').executeTakeFirstOrThrow();
    const bin = await db.insertInto('estoque_bins').values({
      empresa_id: empresa, nome: 'Estoque', codigo: 'A-TESTE', local_id: local.id,
    }).returning('id').executeTakeFirstOrThrow();
    const posicao = await db.insertInto('produto_localizacoes').values({
      empresa_id: empresa, produto_id: p.id, localizacao: 'Antiga', quantidade: 25, origem: 'bling',
    }).returning('id').executeTakeFirstOrThrow();
    const url = '/api/produtos/' + p.id + '/localizacoes';
    const atualizada = await app.inject({ method: 'POST', url, payload: { bin_id: bin.id, posicaoId: posicao.id } });
    expect(atualizada.statusCode).toBe(200);
    expect((await app.inject(url)).json()).toMatchObject({
      localizacoes: [{ bin_codigo: 'A-TESTE', quantidade_validada: false, disponivel: null }],
    });
    const disponiveis = await app.inject('/api/produtos?disponibilidade=disponivel&search=NAD-01');
    const reservados = await app.inject('/api/produtos?disponibilidade=reservado&localizacao=A-TESTE');
    expect(disponiveis.statusCode, disponiveis.body).toBe(200);
    expect(reservados.statusCode, reservados.body).toBe(200);
    expect(disponiveis.json().items).toHaveLength(0);
    expect(reservados.json()).toMatchObject({ total: 1, items: [{ id: p.id }] });
  });

  it('lista apenas o produto conectado e preserva a consulta da cópia anterior', async () => {
    const conexao = await db.insertInto('integracao_bling').values({
      empresa_id: empresa, client_id: 'catalogo-test', nome: 'Catálogo atual',
    }).returning('id').executeTakeFirstOrThrow();
    const atual = await db.insertInto('produtos').values({
      empresa_id: empresa, integracao_id: conexao.id, id_bling: 125445, codigo: 'COPIA-QA',
      nome: 'QA Produto atual',
    }).returning('id').executeTakeFirstOrThrow();
    const anterior = await db.insertInto('produtos').values({
      empresa_id: empresa, id_bling: 125445, codigo: 'copia-qa', nome: 'QA Produto anterior',
    }).returning('id').executeTakeFirstOrThrow();

    const catalogo = await app.inject('/api/produtos?search=QA%20Produto');
    expect(catalogo.statusCode, catalogo.body).toBe(200);
    expect(catalogo.json()).toMatchObject({ total: 1, items: [{ id: atual.id }] });
    const legado = await app.inject('/api/produtos?search=QA%20Produto&catalogo=legado');
    expect(legado.statusCode, legado.body).toBe(200);
    expect(legado.json()).toMatchObject({ total: 1, items: [{ id: anterior.id }] });
    expect((await app.inject('/api/produtos/' + anterior.id)).statusCode).toBe(200);
  });
});
