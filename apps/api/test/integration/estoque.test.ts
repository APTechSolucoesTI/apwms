import { randomUUID } from 'node:crypto';
import { createDb, migrate, sql } from '@wms/db';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, type RequestContext } from '../../src/authz/context.js';
import { registerEstoque } from '../../src/modules/estoque.js';
import { registerEstoqueColetor } from '../../src/modules/estoque-coletor.js';
import { registerBling } from '../../src/modules/bling.js';
import type { Resources } from '../../src/modules/resources.js';

const url = process.env.WMS_CATALOG_TEST_DATABASE_URL;

describe.skipIf(!url)('endereçamento físico no PostgreSQL', () => {
  const empresa = randomUUID();
  const outra = randomUUID();
  const usuario = randomUUID();
  const app = Fastify();
  const db = createDb(url ?? '');

  beforeAll(async () => {
    if (new URL(url!).hostname !== '127.0.0.1') throw new Error('Use um banco descartável em loopback.');
    await migrate(url!);
    await db.insertInto('empresas').values([empresa, outra].map((id) => ({ id, nome: 'Estoque teste', slug: id }))).execute();
    await db.insertInto('usuarios').values({ id: usuario, nome: 'Operador teste', email: `${usuario}@example.test`, senha_hash: 'teste' }).execute();
    app.addHook('preHandler', async (req) => {
      req.ctx = { empresaId: req.headers['x-outra'] ? outra : empresa, userId: usuario, papel: req.headers['x-leitura'] ? 'operador' : 'admin' } as RequestContext;
    });
    app.setErrorHandler((error, _req, reply) =>
      error instanceof ApiError ? reply.code(error.statusCode).send({ code: error.code }) : reply.send(error),
    );
    registerEstoque(app, db);
    registerEstoqueColetor(app, db);
    registerBling(app, { db } as Resources);
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await db.deleteFrom('empresas').where('id', 'in', [empresa, outra]).execute();
    await db.deleteFrom('usuarios').where('id', '=', usuario).execute();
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
      empresa_id: empresa, nome: 'Estoque', codigo: 'A-TESTE', etiqueta: 'Antiga', local_id: local.id,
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

  it('cadastra pela etiqueta, lista vínculos e distingue produtos sem localização por empresa', async () => {
    const local = await db.insertInto('estoque_locais').values({ empresa_id: empresa, nome: 'Galpão etiquetas', tipo: 'Galpão' })
      .returning('id').executeTakeFirstOrThrow();
    const produto = await db.insertInto('produtos').values({ empresa_id: empresa, codigo: 'SKU-X-01', nome: 'Produto para consulta' })
      .returning('id').executeTakeFirstOrThrow();
    const payload = { local_id: local.id, etiqueta: 'E-013', ordem_coleta: 7, capacidade: 16 };
    const created = await app.inject({ method: 'POST', url: '/api/estoque/bins', payload });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().bin.id;
    expect(await app.inject({ method: 'POST', url: '/api/estoque/bins', payload: { ...payload, etiqueta: 'e-013' } }))
      .toHaveProperty('statusCode', 409);
    const faltantes = '/api/estoque/produtos-sem-localizacao?search=SKU-X-01';
    expect((await app.inject(faltantes)).json()).toMatchObject({ total: 1, produtos: [{ id: produto.id }] });
    const vinculo = await app.inject({ method: 'POST', url: '/api/produtos/' + produto.id + '/localizacoes', payload: { bin_id: id } });
    expect(vinculo.statusCode, vinculo.body).toBe(200);
    const itens = `/api/estoque/bins/${id}/produtos`;
    expect((await app.inject(itens)).json()).toMatchObject({ total: 1, produtos: [{ id: produto.id, posicao_id: vinculo.json().id, quantidade_validada: false }] });
    expect((await app.inject('/api/estoque/bins?search=E-013')).json()).toMatchObject({ bins: [{ id, total_produtos: 1 }] });
    expect((await app.inject(faltantes)).json()).toMatchObject({ total: 0 });
    expect((await app.inject({ url: itens, headers: { 'x-outra': '1' } })).statusCode).toBe(404);
    expect((await app.inject({ url: faltantes, headers: { 'x-outra': '1' } })).json()).toMatchObject({ total: 0 });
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

  it('preserva o saldo por localização, protege troca com estoque e respeita a remoção manual de vínculo automático', async () => {
    const integracao = await db.insertInto('integracao_bling').values({ empresa_id: empresa, client_id: 'enderecos-continuos', nome: 'Endereços contínuos' })
      .returning('id').executeTakeFirstOrThrow();
    const produto = await db.insertInto('produtos').values({ empresa_id: empresa, integracao_id: integracao.id, id_bling: 12047, codigo: 'V-123', nome: 'Vínculo móvel', localizacao_bling: 'AUTO-01' })
      .returning('id').executeTakeFirstOrThrow();
    await sql`select sincronizar_localizacao_bling(${empresa}::uuid, ${produto.id}::uuid)`.execute(db);
    const principal = await db.selectFrom('produto_localizacoes').selectAll().where('empresa_id', '=', empresa).where('produto_id', '=', produto.id).executeTakeFirstOrThrow();
    const local = await db.insertInto('estoque_locais').values({ empresa_id: empresa, nome: 'Área complementar', tipo: 'área' }).returning('id').executeTakeFirstOrThrow();
    const destino = await db.insertInto('estoque_bins').values({ empresa_id: empresa, local_id: local.id, codigo: 'MANUAL-01', nome: 'MANUAL-01', etiqueta: 'MANUAL-01' }).returning('id').executeTakeFirstOrThrow();
    const rota = `/api/produtos/${produto.id}/localizacoes`;
    const chamada = (payload: object) => app.inject({ method: 'POST', url: rota, payload });
    async function contar(quantidade: number) {
      const id = randomUUID();
      const base = '/api/estoque/operacoes-coletor';
      const criar = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
      expect((await criar(base, { id, tipo: 'inventario', produtoId: produto.id, destinoId: principal.bin_id })).statusCode).toBe(201);
      expect((await criar(`${base}/${id}/leituras`, { etapa: 0, codigo: 'AUTO-01' })).statusCode).toBe(200);
      expect((await criar(`${base}/${id}/leituras`, { etapa: 1, codigo: 'V-123' })).statusCode).toBe(200);
      expect((await criar(`${base}/${id}/concluir`, { quantidade })).statusCode).toBe(200);
    }
    expect((await chamada({ bin_id: principal.bin_id! })).statusCode).toBe(200);
    expect((await app.inject(rota)).json().localizacoes[0].origem).toBe('bling');
    await contar(3);
    expect((await chamada({ posicaoId: principal.id, bin_id: destino.id })).statusCode).toBe(409);
    await contar(0);
    expect((await chamada({ posicaoId: principal.id, bin_id: destino.id })).statusCode).toBe(200);
    await sql`select sincronizar_localizacao_bling(${empresa}::uuid, ${produto.id}::uuid)`.execute(db);
    expect((await app.inject(rota)).json().localizacoes).toMatchObject([{ id: principal.id, bin_etiqueta: 'MANUAL-01', quantidade: '0', origem: 'wms' }]);
    expect((await app.inject({ method: 'DELETE', url: rota + '/' + principal.id })).statusCode).toBe(200);
  });
});
