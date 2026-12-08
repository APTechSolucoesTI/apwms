import { randomUUID } from 'node:crypto';
import { createDb, migrate } from '@wms/db';
import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/authz/context.js';
import { registerBling } from '../../src/modules/bling.js';
import type { Resources } from '../../src/modules/resources.js';

const databaseUrl = process.env.WMS_CATALOG_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('alterações de posições WMS com PostgreSQL', () => {
  const app = Fastify();
  const db = createDb(databaseUrl ?? '');
  const empresas = [randomUUID(), randomUUID()];
  const [empresaId, outraEmpresaId] = empresas as [string, string];
  const produtoId = randomUUID();
  const usuarioId = randomUUID();
  const posicaoId = randomUUID();
  const depositoId = randomUUID();
  const depositoOutraEmpresa = randomUUID();
  const url = `/api/produtos/${produtoId}/localizacoes`;

  beforeAll(async () => {
    await migrate(databaseUrl!);
    await db
      .insertInto('empresas')
      .values(empresas.map((id) => ({ id, slug: id, nome: 'Empresa teste' })))
      .execute();
    await db.insertInto('usuarios').values({
      id: usuarioId, nome: 'Operador de teste', email: usuarioId + '@example.test', senha_hash: 'nao-usado',
    }).execute();
    await db
      .insertInto('produtos')
      .values({
        id: produtoId,
        empresa_id: empresaId,
        codigo: 'SKU',
        nome: 'Produto',
        localizacao_wms: 'BIN-1',
      })
      .execute();
    await db
      .insertInto('depositos')
      .values([
        { id: depositoId, empresa_id: empresaId, descricao: 'Depósito' },
        {
          id: depositoOutraEmpresa,
          empresa_id: outraEmpresaId,
          descricao: 'Depósito de outra empresa',
        },
      ])
      .execute();
    app.addHook('preHandler', (req, _reply, done) => {
      req.ctx = {
        empresaId: req.headers['x-test-company'] === 'outra' ? outraEmpresaId : empresaId,
        papel: 'admin',
        userId: usuarioId,
        requestId: req.id,
        ip: req.ip,
        sessionHash: 'teste',
      };
      done();
    });
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof ApiError) return reply.code(error.statusCode).send({ code: error.code });
      return reply.send(error);
    });
    registerBling(app, { db } as Resources);
  }, 30_000);

  beforeEach(async () => {
    await db.deleteFrom('produto_localizacoes').where('produto_id', '=', produtoId).execute();
    await db
      .insertInto('produto_localizacoes')
      .values({
        id: posicaoId,
        empresa_id: empresaId,
        produto_id: produtoId,
        localizacao: 'BIN-1',
        quantidade: 5,
        quantidade_reservada: 3,
        principal: true,
      })
      .execute();
  });

  afterAll(async () => {
    await app.close();
    await db.deleteFrom('empresas').where('id', 'in', empresas).execute();
    await db.deleteFrom('usuarios').where('id', '=', usuarioId).execute();
    await db.destroy();
  });

  it('impede marcar ou excluir uma posição de outra empresa', async () => {
    const headers = { 'x-test-company': 'outra' };
    const marcar = await app.inject({ method: 'POST', url, headers, payload: { posicaoId } });
    const excluir = await app.inject({ method: 'DELETE', url: `${url}/${posicaoId}`, headers });
    expect(marcar.statusCode).toBe(404);
    expect(excluir.statusCode).toBe(404);
    expect(
      await db
        .selectFrom('produto_localizacoes')
        .select('principal')
        .where('id', '=', posicaoId)
        .executeTakeFirst(),
    ).toEqual({ principal: true });
  });

  it('reserva cadastro ao Bling e mantém a edição da configuração operacional', async () => {
    const integracaoId = randomUUID();
    await db.insertInto('integracao_bling').values({
      id: integracaoId, empresa_id: empresaId, client_id: 'teste-cadastro-oficial',
    }).execute();
    const oficialId = (await db.insertInto('produtos').values({
      empresa_id: empresaId, integracao_id: integracaoId, id_bling: 1802001,
      codigo: 'OFICIAL', nome: 'Nome do Bling',
    }).returning('id').executeTakeFirstOrThrow()).id;
    const target = `/api/produtos/${oficialId}`;

    const cadastro = await app.inject({ method: 'PATCH', url: target, payload: { nome: 'Nome local' } });
    expect(cadastro.statusCode).toBe(409);
    expect(cadastro.json()).toEqual({ code: 'cadastro_bling' });

    const operacao = await app.inject({
      method: 'PATCH', url: target, payload: { modo_separacao: 'medida', orientacao_medida: 'Validar comprimento' },
    });
    expect(operacao.statusCode).toBe(200);
    expect(operacao.json()).toMatchObject({ nome: 'Nome do Bling', modo_separacao: 'medida' });
  });

  it('exibe o pai e as variações somente da conta Bling do produto', async () => {
    const conexao = randomUUID();
    const outraConexao = randomUUID();
    await db.insertInto('integracao_bling').values([
      { id: conexao, empresa_id: empresaId, nome: 'Conta principal', client_id: 'conta-principal' },
      { id: outraConexao, empresa_id: empresaId, nome: 'Conta secundária', client_id: 'conta-secundaria' },
    ]).execute();
    const [pai, filha] = await db.insertInto('produtos').values([
      { empresa_id: empresaId, integracao_id: conexao, id_bling: 1802101, codigo: 'PAI', nome: 'Produto pai', formato: 'V' },
      { empresa_id: empresaId, integracao_id: conexao, id_bling: 1802102, id_bling_produto_pai: 1802101, codigo: 'AZUL', nome: 'Produto azul' },
      { empresa_id: empresaId, integracao_id: outraConexao, id_bling: 1802103, id_bling_produto_pai: 1802101, codigo: 'VERDE', nome: 'Outra conta' },
    ]).returning('id').execute();

    const respostaPai = await app.inject({ url: `/api/produtos/${pai!.id}` });
    expect(respostaPai.json().variacoes).toMatchObject([{ id: filha!.id, codigo: 'AZUL' }]);
    const respostaFilha = await app.inject({ url: `/api/produtos/${filha!.id}` });
    expect(respostaFilha.json().produto_pai).toMatchObject({ id: pai!.id, codigo: 'PAI' });
  });

  it('impede contagem física pelo cadastro e remoção de posição reservada', async () => {
    const ajustar = await app.inject({
      method: 'POST',
      url,
      payload: { posicaoId, quantidade: 10 },
    });
    const excluir = await app.inject({ method: 'DELETE', url: `${url}/${posicaoId}` });
    expect(ajustar.statusCode).toBe(409);
    expect(ajustar.json()).toEqual({ code: 'saldo_exige_coletor' });
    expect(excluir.statusCode).toBe(409);
    const posicao = await db
      .selectFrom('produto_localizacoes')
      .select(['quantidade', 'quantidade_reservada'])
      .where('id', '=', posicaoId)
      .executeTakeFirstOrThrow();
    expect([Number(posicao.quantidade), Number(posicao.quantidade_reservada)]).toEqual([5, 3]);
  });

  it('valida o depósito e mantém somente uma posição principal após gravações concorrentes', async () => {
    const invalida = await app.inject({
      method: 'POST',
      url,
      payload: {
        localizacao: 'BIN-EXTERNO',
        deposito_id: depositoOutraEmpresa,
      },
    });
    expect(invalida.statusCode).toBe(404);
    const criar = (localizacao: string) =>
      app.inject({
        method: 'POST',
        url,
        payload: {
          localizacao,
          deposito_id: depositoId,
          principal: true,
        },
      });
    const respostas = await Promise.all([criar('BIN-A'), criar('BIN-B')]);
    expect(respostas.map((resposta) => resposta.statusCode)).toEqual([200, 200]);
    const principais = await db
      .selectFrom('produto_localizacoes')
      .select('localizacao')
      .where('produto_id', '=', produtoId)
      .where('principal', '=', true)
      .execute();
    const produto = await db
      .selectFrom('produtos')
      .select('localizacao_wms')
      .where('id', '=', produtoId)
      .executeTakeFirstOrThrow();
    expect(principais).toEqual([{ localizacao: produto.localizacao_wms }]);
  });

  it('promove outra posição quando a principal vazia é removida', async () => {
    const criar = await app.inject({
      method: 'POST',
      url,
      payload: { localizacao: 'BIN-VAZIO', principal: true },
    });
    expect(criar.statusCode).toBe(200);
    const excluir = await app.inject({ method: 'DELETE', url: `${url}/${criar.json().id}` });
    expect(excluir.statusCode).toBe(200);
    const produto = await db
      .selectFrom('produtos')
      .select('localizacao_wms')
      .where('id', '=', produtoId)
      .executeTakeFirstOrThrow();
    const posicao = await db
      .selectFrom('produto_localizacoes')
      .select('principal')
      .where('id', '=', posicaoId)
      .executeTakeFirstOrThrow();
    expect(produto.localizacao_wms).toBe('BIN-1');
    expect(posicao.principal).toBe(true);
  });
});
