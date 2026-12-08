import { randomUUID } from 'node:crypto';
import { createDb, migrate } from '@wms/db';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, type RequestContext } from '../../src/authz/context.js';
import { registerEstoqueColetor } from '../../src/modules/estoque-coletor.js';

const database = process.env.WMS_CATALOG_TEST_DATABASE_URL;
const rota = '/api/estoque/operacoes-coletor';

describe.skipIf(!database)('operações de estoque por leitura', () => {
  const db = createDb(database ?? '');
  const app = Fastify();
  const [empresa, outra, operador, colega, produto, doca, prateleira] = [
    randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(),
  ];

  beforeAll(async () => {
    if (new URL(database!).hostname !== '127.0.0.1') throw Error('Use um banco local de testes.');
    await migrate(database!);
    await db.insertInto('empresas').values([empresa!, outra!].map(id => ({ id, slug: id, nome: 'Teste de coleta' }))).execute();
    await db.insertInto('usuarios').values([operador!, colega!].map(id => ({ id, email: id + '@example.test', nome: 'Operador teste', senha_hash: 'teste' }))).execute();
    await db.insertInto('produtos').values({ id: produto, empresa_id: empresa!, codigo: 'SKU-1', gtin: '7895000012345', nome: 'Produto teste' }).execute();
    const local = await db.insertInto('estoque_locais').values({ empresa_id: empresa!, nome: 'Galpão', tipo: 'galpao' }).returning('id').executeTakeFirstOrThrow();
    await db.insertInto('estoque_bins').values([
      { id: doca, codigo: 'DOCA', etiqueta: 'DOCA-01', nome: 'Recebimento', empresa_id: empresa!, local_id: local.id },
      { id: prateleira, codigo: 'A-01', etiqueta: 'ETQ-A-01', nome: 'Prateleira', empresa_id: empresa!, local_id: local.id },
    ]).execute();
    app.addHook('preHandler', async req => {
      req.ctx = { empresaId: req.headers['x-outra'] ? outra : empresa, userId: req.headers['x-colega'] ? colega : operador,
        papel: req.headers['x-leitura'] ? 'financeiro' : 'operador' } as RequestContext;
    });
    app.setErrorHandler((error, _req, reply) => error instanceof ApiError
      ? reply.status(error.statusCode).send({ code: error.code }) : reply.send(error));
    registerEstoqueColetor(app, db);
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await db.deleteFrom('empresas').where('id', 'in', [empresa!, outra!]).execute();
    await db.deleteFrom('usuarios').where('id', 'in', [operador!, colega!]).execute();
    await db.destroy();
  });

  const abrir = (tipo: string, destinoId: string = doca, origemId?: string, id = randomUUID()) => app.inject({
    method: 'POST', url: rota, payload: { id, tipo, produtoId: produto, destinoId, origemId },
  });
  const ler = (id: string, etapa: number, codigo: string) => app.inject({ method: 'POST', url: `${rota}/${id}/leituras`, payload: { etapa, codigo } });
  const concluir = (id: string, quantidade: number) => app.inject({ method: 'POST', url: `${rota}/${id}/concluir`, payload: { quantidade } });
  const saldos = () => db.selectFrom('produto_localizacoes').select(['bin_id', 'quantidade', 'quantidade_validada'])
    .where('produto_id', '=', produto!).execute().then(rows => new Map(rows.map(row => [row.bin_id, Number(row.quantidade)])));

  it('vincula leituras em ordem ao operador e à empresa e atualiza os saldos de todas as etapas exatamente uma vez', async () => {
    const id = randomUUID();
    expect((await abrir('recebimento', doca, undefined, id)).statusCode).toBe(201);
    expect((await abrir('recebimento', doca, undefined, id)).statusCode).toBe(200);
    expect((await abrir('inventario', doca, undefined, id)).statusCode).toBe(409);
    for (const headers of [{ 'x-outra': '1' }, { 'x-colega': '1' }]) {
      expect((await app.inject({ url: `${rota}/${id}`, headers })).statusCode).toBe(404);
    }
    expect((await app.inject({ url: rota, headers: { 'x-leitura': '1' } })).statusCode).toBe(403);
    expect((await concluir(id, 10)).statusCode).toBe(409);
    expect((await ler(id, 1, 'SKU-1')).statusCode).toBe(409);
    expect((await ler(id, 0, 'A-01')).statusCode).toBe(422);
    expect((await ler(id, 0, 'DOCA-01')).statusCode).toBe(200);
    expect((await ler(id, 0, 'DOCA-01')).json().operacao.leituras).toHaveLength(1);
    expect((await ler(id, 1, 'ERRADO')).statusCode).toBe(422);
    expect((await ler(id, 1, 'WMS-P:' + produto)).statusCode).toBe(200);
    expect((await concluir(id, 1.25)).statusCode).toBe(422);
    expect((await Promise.all([concluir(id, 10), concluir(id, 10)])).map(r => r.statusCode)).toEqual([200, 200]);
    expect((await concluir(id, 11)).statusCode).toBe(409);
    expect((await saldos()).get(doca)).toBe(10);

    async function transferir(tipo: string, origemId: string, destinoId: string, origem: string, destino: string, quantidade: number) {
      const operação = await abrir(tipo, destinoId, origemId);
      expect(operação.statusCode, operação.body).toBe(201);
      const idOperacao = operação.json().operacao.id as string;
      for (const [etapa, codigo] of [origem, '7895000012345', destino].entries()) expect((await ler(idOperacao, etapa, codigo)).statusCode).toBe(200);
      return concluir(idOperacao, quantidade);
    }
    expect((await transferir('armazenagem', doca!, prateleira!, 'DOCA-01', 'ETQ-A-01', 7)).statusCode).toBe(200);
    expect((await transferir('movimentacao', prateleira!, doca!, 'ETQ-A-01', 'DOCA-01', 2)).statusCode).toBe(200);
    expect((await transferir('movimentacao', doca!, prateleira!, 'DOCA-01', 'ETQ-A-01', 6)).statusCode).toBe(409);
    expect(await saldos()).toEqual(new Map([[doca, 5], [prateleira, 5]]));

    const inventario = (await abrir('inventario', prateleira)).json().operacao.id as string;
    expect((await ler(inventario, 0, 'ETQ-A-01')).statusCode).toBe(200);
    expect((await ler(inventario, 1, 'SKU-1')).statusCode).toBe(200);
    expect((await concluir(inventario, 0)).statusCode).toBe(200);
    expect((await saldos()).get(prateleira)).toBe(0);
    const movimentos = await db.selectFrom('estoque_movimentos').select(['tipo', 'usuario_id'])
      .where('produto_id', '=', produto!).execute();
    expect(movimentos.map(m => m.tipo).sort()).toEqual(['ajuste', 'entrada', 'transferencia', 'transferencia', 'transferencia', 'transferencia']);
    expect(movimentos.every(m => m.usuario_id === operador)).toBe(true);

    async function contagemNaDoca() {
      const idContagem = (await abrir('inventario', doca)).json().operacao.id as string;
      expect((await ler(idContagem, 0, 'DOCA-01')).statusCode).toBe(200);
      expect((await ler(idContagem, 1, 'SKU-1')).statusCode).toBe(200);
      return idContagem;
    }
    const contagemDesatualizada = await contagemNaDoca();
    await db.updateTable('produto_localizacoes').set({ quantidade_reservada: 2 }).where('produto_id', '=', produto).where('bin_id', '=', doca).execute();
    expect((await concluir(contagemDesatualizada, 5)).json()).toEqual({ code: 'contagem_desatualizada' });
    expect((await concluir(await contagemNaDoca(), 1)).json()).toEqual({ code: 'saldo_reservado' });
    expect((await saldos()).get(doca)).toBe(5);
  });
});
