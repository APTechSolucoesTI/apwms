import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createDb, sql } from '@wms/db';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, type RequestContext } from '../../src/authz/context.js';
import { registerFullImport } from '../../src/modules/full-import.js';
import { registerSeparacao } from '../../src/modules/separacao.js';
import type { Resources } from '../../src/modules/resources.js';

const url = process.env.WMS_FULL_TEST_DATABASE_URL;
const schema = 'full_zpl_' + randomUUID().replaceAll('-', '');
const empresaId = randomUUID();
const outraEmpresaId = randomUUID();
const userId = randomUUID();
const arquivo = '^XA\n^CI28\n^FO65,18^BCN,54,N,N^FDCODE123^FS\n^FO22,115^A0N,18,18^FB370,2,0,L^FH^FDProduto _C3_A7^FS\n^FO22,170^FH^FDSKU: A_2D1^FS\n^PQ2,0,1,Y^XZ\n';
const payload = { nomeArquivo: 'Envio-83882260-Etiquetas-de-produtos.txt', dados: Buffer.from(arquivo).toString('base64') };

describe.skipIf(!url)('importação Full em PostgreSQL', () => {
  const app = Fastify();
  let adminDb: Resources['db'];
  let db: Resources['db'];

  beforeAll(async () => {
    const isolated = new URL(url!);
    if (!['127.0.0.1', 'localhost'].includes(isolated.hostname)) throw new Error('Use um PostgreSQL local.');
    adminDb = createDb(isolated.toString());
    await sql`create schema ${sql.id(schema)}`.execute(adminDb);
    isolated.searchParams.set('options', '-csearch_path=' + schema);
    db = createDb(isolated.toString());
    const migrations = new URL('../../../../packages/db/migrations/', import.meta.url);
    for (const name of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
      await sql.raw(await readFile(new URL(name, migrations), 'utf8')).execute(db);
    }
    await db.insertInto('empresas').values([
      { id: empresaId, nome: 'Empresa A', slug: 'empresa-a' },
      { id: outraEmpresaId, nome: 'Empresa B', slug: 'empresa-b' },
    ]).execute();
    await db.insertInto('usuarios').values({ id: userId, nome: 'Teste', email: 'wms@example.test', senha_hash: 'teste' }).execute();
    const produto = await db.insertInto('produtos').values({ empresa_id: empresaId, codigo: 'A-1', nome: 'Produto oficial' }).returning('id').executeTakeFirstOrThrow();
    await db.insertInto('produtos').values({ empresa_id: empresaId, codigo: 'A-1', nome: 'Cadastro excluído', situacao: 'E' }).execute();
    await db.insertInto('produto_localizacoes').values({ empresa_id: empresaId, produto_id: produto.id, localizacao: 'A01', quantidade: 4, quantidade_validada: true }).execute();
    app.addHook('preHandler', async (req) => {
      req.ctx = { empresaId: req.headers['x-test-company'] ? outraEmpresaId : empresaId, userId, papel: 'admin' } as RequestContext;
    });
    app.setErrorHandler((e, _req, reply) => {
      if (e instanceof ApiError) return reply.code(e.statusCode).send({ code: e.code });
      return reply.send(e);
    });
    registerFullImport(app, { db } as Resources);
    registerSeparacao(app, { db, io: { to: () => ({ emit() {} }) } as unknown as Resources['io'] } as Resources);
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await db?.destroy();
    if (adminDb) {
      await sql`drop schema if exists ${sql.id(schema)} cascade`.execute(adminDb);
      await adminDb.destroy();
    }
  });

  it('vincula SKU, isola a empresa, preserva os bytes e impede duplicatas concorrentes', async () => {
    const prefix = '/api/remessas-full/importacoes/zpl';
    const inspect = await app.inject({ method: 'POST', url: prefix + '/previa', payload });
    expect(inspect.statusCode).toBe(200);
    expect(inspect.json()).toMatchObject({ envioExterno: '83882260', totalQuantity: 2, itens: [{ sku: 'A-1', barcode: 'CODE123', status: 'pronto', nome: 'Produto oficial' }] });
    const outro = await app.inject({ method: 'POST', url: prefix + '/previa', payload, headers: { 'x-test-company': 'B' } });
    expect(outro.json().itens[0]).toMatchObject({ status: 'nao_encontrado', nome: null });
    const registros = await Promise.all([randomUUID(), randomUUID()].map((operacaoId) => app.inject({ method: 'POST', url: prefix + '/confirmar', payload: { ...payload, operacaoId } })));
    expect(registros.map((resposta) => resposta.statusCode).sort()).toEqual([201, 409]);
    const id = registros.find((resposta) => resposta.statusCode === 201)!.json().id;
    const download = await app.inject(`/api/remessas-full/${id}/etiquetas/original`);
    expect(download.rawPayload.equals(Buffer.from(arquivo))).toBe(true);
    expect((await app.inject({ url: `/api/remessas-full/${id}/etiquetas/original`, headers: { 'x-test-company': 'B' } })).statusCode).toBe(404);

    const item = await db.selectFrom('remessa_itens').select('id').where('remessa_id', '=', id).executeTakeFirstOrThrow();
    const scan = (etapa: string, operacaoId: string, codigo = 'CODE123') => app.inject({
      method: 'POST', url: `/api/separacao/item/${item.id}/conferir`, payload: { ok: true, operacaoId, etapa, codigo },
    });
    expect((await scan('separar', randomUUID(), 'ERRADO')).statusCode).toBe(422);
    expect((await scan('conferir', randomUUID())).statusCode).toBe(409);
    const operacao = randomUUID();
    const leituras = await Promise.all([scan('separar', operacao), scan('separar', operacao)]);
    expect(leituras.map(r => Number(r.json().item.qtd_coletada))).toEqual([1, 1]);
    expect(Number((await scan('separar', randomUUID())).json().item.qtd_coletada)).toBe(2);
    expect(Number((await scan('conferir', randomUUID())).json().item.qtd_conferida_zpl)).toBe(1);
    expect((await scan('conferir', randomUUID())).json().item.status_item).toBe('conferido');
    expect((await app.inject({ method: 'POST', url: `/api/separacao/remessa/${id}/conferir-final`, payload: { nf_numero: 'QA-123' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: `/api/separacao/remessa/${id}/concluir` })).json().remessa.status_wms).toBe('concluido');
  });
});
