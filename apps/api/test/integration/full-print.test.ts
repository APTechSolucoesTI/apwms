import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { createDb, sql } from '@wms/db';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, type RequestContext } from '../../src/authz/context.js';
import { registerFullPrinting } from '../../src/modules/full-print.js';
import { registerModelosEtiquetas } from '../../src/modules/modelos-etiquetas.js';
import type { Resources } from '../../src/modules/resources.js';

const databaseUrl = process.env.WMS_FULL_TEST_DATABASE_URL;
const schema = 'full_print_' + randomUUID().replaceAll('-', '');
const empresaId = randomUUID();
const outraEmpresaId = randomUUID();
const userId = randomUUID();
const remessaId = randomUUID();
const block = '^XA^CI28^FO65,18^BCN,54,N,N^FDMLAB123^FS^FO22,115^A0N,18,18^FDProduto de teste^FS^FO22,170^FDSKU: A-1^FS^PQ4,0,1,Y^XZ';

describe.skipIf(!databaseUrl)('impressão Full em PostgreSQL', () => {
  const app = Fastify();
  let publicDb: Resources['db'];
  let db: Resources['db'];

  beforeAll(async () => {
    const isolated = new URL(databaseUrl!);
    if (!['127.0.0.1', 'localhost'].includes(isolated.hostname)) throw new Error('Use um PostgreSQL local.');
    publicDb = createDb(isolated.toString());
    await publicDb.schema.createSchema(schema).execute();
    isolated.searchParams.set('options', '-csearch_path=' + schema);
    db = createDb(isolated.toString());
    const directory = new URL('../../../../packages/db/migrations/', import.meta.url);
    for (const name of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      await sql.raw(await readFile(new URL(name, directory), 'utf8')).execute(db);
    }
    await db.insertInto('empresas').values([
      { id: empresaId, nome: 'Empresa A', slug: 'empresa-a' },
      { id: outraEmpresaId, nome: 'Empresa B', slug: 'empresa-b' },
    ]).execute();
    await db.insertInto('usuarios').values({ id: userId, nome: 'Teste', email: 'print@example.test', senha_hash: 'teste' }).execute();
    await db.insertInto('remessas_full').values({
      id: remessaId, empresa_id: empresaId, id_remessa_ml: 'envio-teste', zpl_original: Buffer.from(block),
    }).execute();
    app.addHook('preHandler', async (req) => {
      req.ctx = { empresaId: req.headers['x-test-company'] ? outraEmpresaId : empresaId, userId, papel: req.headers['x-test-operator'] ? 'operador' : 'admin' } as RequestContext;
    });
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof ApiError) return reply.code(error.statusCode).send({ code: error.code });
      return reply.send(error);
    });
    registerFullPrinting(app, { db } as Resources);
    registerModelosEtiquetas(app, db);
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await db?.destroy();
    if (publicDb) {
      await publicDb.schema.dropSchema(schema).ifExists().cascade().execute();
      await publicDb.destroy();
    }
  });

  it('envia o ZPL oficial parcial uma vez, isola empresas e registra o resultado', async () => {
    const visualizar = '/api/remessas-full/' + remessaId + '/etiquetas';
    expect((await app.inject(visualizar)).json()).toMatchObject({ blocks: [{ zpl: block }], totalQuantity: 4 });
    expect((await app.inject({ url: visualizar, headers: { 'x-test-company': 'B' } })).statusCode).toBe(404);
    const create = await app.inject({
      method: 'POST', url: '/api/impressoras',
      payload: { nome: 'Zebra Estoque', modo: 'rede', destino: '192.168.3.41' },
    });
    expect(create.statusCode).toBe(201);
    const { id, token } = create.json();
    expect(token).toMatch(/^[\w-]{43}$/);
    expect((await app.inject('/api/impressoras')).body).not.toContain(token);
    expect((await app.inject({ url: '/api/impressoras', headers: { 'x-test-company': 'B' } })).json()).toEqual([]);
    const imprimir = '/api/remessas-full/' + remessaId + '/impressoes';
    const payload = { impressoraId: id, operacaoId: randomUUID(), selecao: [{ index: 0, quantity: 2 }] };
    const enqueue = () => app.inject({ method: 'POST', url: imprimir, payload });
    const queued = await Promise.all([enqueue(), enqueue()]);
    expect(queued.map((response) => response.statusCode).sort()).toEqual([200, 201]);
    expect(queued[0]!.json().id).toEqual(queued[1]!.json().id);
    expect((await app.inject({ method: 'POST', url: imprimir, payload, headers: { 'x-test-company': 'B' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/agente-impressao/buscar' })).statusCode).toBe(401);
    const headers = { authorization: 'Bearer ' + token };
    const claim = () => app.inject({ method: 'POST', url: '/api/agente-impressao/buscar', headers });
    const responses = await Promise.all([claim(), claim()]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 204]);
    const job = responses.find((response) => response.statusCode === 200)!.json();
    expect(job.zpl).toBe(block.replace('^PQ4', '^PQ2'));
    const acknowledge = () => app.inject({
      method: 'POST', url: '/api/agente-impressao/' + job.id + '/resultado', headers,
      payload: { recebimentoId: job.recebimentoId, status: 'enviado' },
    });
    expect((await acknowledge()).statusCode).toBe(200);
    expect((await acknowledge()).statusCode).toBe(200);
    expect((await app.inject(imprimir)).json()).toMatchObject([{ id: job.id, quantidade: 2, status: 'enviado' }]);
    expect((await app.inject({ url: imprimir, headers: { 'x-test-company': 'B' } })).statusCode).toBe(404);
    const reprint = await app.inject({
      method: 'POST', url: imprimir + '/' + job.id + '/reimprimir',
      payload: { impressoraId: id, operacaoId: randomUUID() },
    });
    expect(reprint.statusCode).toBe(201);
    expect((await claim()).json()).toMatchObject({ id: reprint.json().id, zpl: job.zpl });
    expect((await app.inject(imprimir)).json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: reprint.json().id, reimpressao_de: job.id })]));
    expect((await db.selectFrom('remessas_full').select('zpl_original').where('id', '=', remessaId).executeTakeFirst())?.zpl_original).toEqual(Buffer.from(block));
  });

  it('persiste o modelo por empresa e impede alteração pelo operador', async () => {
    const url = '/api/etiquetas/modelos/produto';
    const formato = { largura_mm: 70, altura_mm: 40, dpi: 300, simbologia: 'code128' };
    const operador = { 'x-test-operator': '1' };
    expect((await app.inject({ url, headers: operador })).json()).toMatchObject({ largura_mm: 60, dpi: 203, simbologia: 'qr' });
    expect((await app.inject({ method: 'PUT', url, payload: formato, headers: operador })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url, payload: formato })).json()).toEqual(formato);
    expect((await app.inject({ url, headers: operador })).json()).toEqual(formato);
    expect((await app.inject({ url, headers: { 'x-test-company': 'B' } })).json()).toMatchObject({ largura_mm: 60, dpi: 203, simbologia: 'qr' });
    expect(await db.selectFrom('auditoria').select('acao').where('empresa_id', '=', empresaId).where('acao', '=', 'etiqueta.modelo_atualizado').execute()).toHaveLength(1);
  });
});
