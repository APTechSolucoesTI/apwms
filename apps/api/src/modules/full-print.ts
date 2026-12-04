import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { TextDecoder } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, conflict, notFound, requireAdmin, requireEmpresa } from '../authz/context.js';
import { hashToken, newToken } from '../plugins/auth.js';
import { buildFullZplPrint, FullZplError, parseFullZpl } from './full-zpl.js';
import type { Resources } from './resources.js';

type Db = Resources['db'];

const printerColumns = ['id', 'nome', 'modo', 'destino', 'ativa', 'padrao', 'agente_visto_em'] as const;
const printColumns = ['id', 'status', 'quantidade', 'criado_em', 'despachado_em', 'finalizado_em', 'erro'] as const;
const lockDurationMs = 120_000;
const testLabel = '^XA^CI28^FO24,24^A0N,30,30^FDTeste de impressora WMS^FS^PQ1^XZ';
const dispatchMissing = 'O agente não confirmou o envio. Confira a impressora antes de reimprimir.';
const idSchema = z.object({ id: z.string().uuid() });
const operationSchema = z.object({ operacaoId: z.string().uuid() });
const printSchema = operationSchema.extend({
  impressoraId: z.string().uuid(),
  selecao: z.array(z.object({ index: z.number().int().nonnegative(), quantity: z.number().int().positive() })).min(1).max(2_000).optional(),
});
const resultSchema = z.object({
  recebimentoId: z.string().uuid(),
  status: z.enum(['enviado', 'falhou', 'indeterminado']),
});

function privateIpv4(destination: string): boolean {
  if (isIP(destination) !== 4) return false;
  const [first, second] = destination.split('.').map(Number);
  return first === 10 || first === 127 || (first === 172 && second! >= 16 && second! <= 31) || (first === 192 && second === 168);
}

const printerSchema = z.object({
  nome: z.string().trim().min(1).max(80),
  modo: z.enum(['rede', 'windows']),
  destino: z.string().trim().min(1).max(180),
}).superRefine(({ modo, destino }, ctx) => {
  if (modo === 'rede' && !privateIpv4(destino)) {
    ctx.addIssue({ code: 'custom', path: ['destino'], message: 'Informe um endereço IPv4 privado da impressora.' });
  }
  if (modo === 'windows' && /[\x00-\x1f\\/]/.test(destino)) {
    ctx.addIssue({ code: 'custom', path: ['destino'], message: 'Informe o nome da fila local do Windows.' });
  }
});

function requireAgentToken(authorization: string | undefined) {
  const token = /^Bearer ([\w-]{43})$/.exec(authorization ?? '')?.[1];
  if (!token) throw unauthorizedAgent();
  return hashToken(token);
}

function unauthorizedAgent() {
  return new ApiError(401, 'agente_sem_acesso', 'O agente precisa de uma chave válida da impressora.');
}

function printerByToken(db: Db, token: string) {
  return db.selectFrom('impressoras_full as impressora')
    .innerJoin('empresas as empresa', 'empresa.id', 'impressora.empresa_id')
    .select(['impressora.id', 'impressora.empresa_id', 'impressora.modo', 'impressora.destino', 'impressora.agente_visto_em'])
    .where('impressora.token_hash', '=', token).where('impressora.ativa', '=', true).where('empresa.ativo', '=', true);
}

function jobsForPrinter(db: Db, companyId: string, printerId: string) {
  return db.selectFrom('impressoes_full')
    .where('empresa_id', '=', companyId)
    .where('impressora_id', '=', printerId);
}

async function expireDispatches(db: Db, companyId: string, filters?: { printerId?: string; remessaId?: string }) {
  let query = db.updateTable('impressoes_full')
    .set({ status: 'indeterminado', erro: dispatchMissing, finalizado_em: new Date() })
    .where('empresa_id', '=', companyId).where('status', '=', 'despachando')
    .where('despachado_em', '<', new Date(Date.now() - lockDurationMs));
  if (filters?.printerId) query = query.where('impressora_id', '=', filters.printerId);
  if (filters?.remessaId) query = query.where('remessa_id', '=', filters.remessaId);
  await query.execute();
}

async function loadRemessa(db: Db, empresaId: string, id: string) {
  const remessa = await db.selectFrom('remessas_full').select(['id', 'zpl_original'])
    .where('empresa_id', '=', empresaId).where('id', '=', id).executeTakeFirst();
  if (!remessa) throw notFound();
  return remessa;
}

function prepareLabels(original: Buffer | null) {
  if (!original) throw new ApiError(404, 'remessa_sem_etiquetas', 'Esta remessa não tem etiquetas ZPL importadas.');
  try {
    return parseFullZpl(new TextDecoder('utf-8', { fatal: true }).decode(original));
  } catch (error) {
    throw new ApiError(422, 'etiquetas_invalidas', error instanceof FullZplError ? error.message : 'O arquivo original não está em UTF-8.');
  }
}

async function enqueuePrint(
  db: Db,
  values: { empresaId: string; userId: string; impressoraId: string; remessaId?: string; reimpressaoDe?: string; operacaoId: string; quantidade: number; zpl: string },
) {
  const pedidoHash = createHash('sha256')
    .update(JSON.stringify([values.impressoraId, values.remessaId ?? null, values.reimpressaoDe ?? null, values.userId, values.zpl])).digest('hex');

  return await db.transaction().execute(async (trx) => {
    const printer = await trx.selectFrom('impressoras_full').select(['id', 'ativa'])
      .where('empresa_id', '=', values.empresaId).where('id', '=', values.impressoraId).forUpdate().executeTakeFirst();
    if (!printer) throw notFound();

    const readExisting = () => trx.selectFrom('impressoes_full').select(['id', 'status', 'pedido_hash'])
      .where('empresa_id', '=', values.empresaId).where('operacao_id', '=', values.operacaoId).executeTakeFirst();
    const existing = await readExisting();
    if (existing) {
      if (existing.pedido_hash !== pedidoHash) throw conflict('A referência da impressão já foi usada com outros dados.');
      return { id: existing.id, status: existing.status, created: false };
    }
    if (!printer.ativa) throw conflict('Selecione uma impressora ativa.');

    const inserted = await trx.insertInto('impressoes_full').values({
      empresa_id: values.empresaId, solicitante_id: values.userId, impressora_id: values.impressoraId,
      remessa_id: values.remessaId ?? null, reimpressao_de: values.reimpressaoDe, operacao_id: values.operacaoId, pedido_hash: pedidoHash,
      quantidade: values.quantidade, zpl: values.zpl,
    }).onConflict((oc) => oc.columns(['empresa_id', 'operacao_id']).doNothing())
      .returning(['id', 'status']).executeTakeFirst();
    if (inserted) return { ...inserted, created: true };
    const concurrent = await readExisting();
    if (!concurrent || concurrent.pedido_hash !== pedidoHash) throw conflict('A referência da impressão já foi usada com outros dados.');
    return { id: concurrent.id, status: concurrent.status, created: false };
  });
}

export function registerFullPrinting(app: FastifyInstance, { db }: Resources) {
  app.get('/api/impressoras', async (req) => {
    const { empresaId } = requireEmpresa(req.ctx);
    return db.selectFrom('impressoras_full').select(printerColumns)
      .where('empresa_id', '=', empresaId).orderBy('padrao', 'desc').orderBy('nome').execute();
  });

  app.post('/api/impressoras', async (req, reply) => {
    const { empresaId } = requireAdmin(req.ctx);
    const fields = printerSchema.parse(req.body);
    const token = newToken();
    const row = await db.transaction().execute(async (trx) => {
      await trx.selectFrom('empresas').select('id').where('id', '=', empresaId).forUpdate().executeTakeFirstOrThrow();
      const standard = await trx.selectFrom('impressoras_full').select('id').where('empresa_id', '=', empresaId).where('padrao', '=', true).executeTakeFirst();
      return trx.insertInto('impressoras_full').values({
        ...fields, empresa_id: empresaId, token_hash: hashToken(token), padrao: !standard,
      }).returning(printerColumns).executeTakeFirstOrThrow();
    });
    return reply.header('Cache-Control', 'no-store').code(201).send({ ...row, token });
  });

  app.patch('/api/impressoras/:id', async (req) => {
    const { empresaId } = requireAdmin(req.ctx);
    const { id } = idSchema.parse(req.params);
    const input = z.object({ ativa: z.boolean().optional(), padrao: z.literal(true).optional(), nome: z.string().trim().min(1).max(80).optional() }).parse(req.body);
    return db.transaction().execute(async (trx) => {
      await trx.selectFrom('empresas').select('id').where('id', '=', empresaId).forUpdate().executeTakeFirstOrThrow();
      const target = await trx.selectFrom('impressoras_full').select(['ativa', 'padrao']).where('empresa_id', '=', empresaId).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!target) throw notFound();
      const ativa = input.ativa ?? target.ativa;
      if (!ativa && input.padrao) throw conflict('Ative a impressora antes de defini-la como padrão.');
      if (input.padrao) {
        await trx.updateTable('impressoras_full').set('padrao', false).where('empresa_id', '=', empresaId).where('padrao', '=', true).where('id', '<>', id).execute();
      }
      return trx.updateTable('impressoras_full').set({
        ativa, padrao: ativa && (input.padrao ?? target.padrao), ...(input.nome !== undefined ? { nome: input.nome } : {}), atualizado_em: new Date(),
      }).where('empresa_id', '=', empresaId).where('id', '=', id).returning(printerColumns).executeTakeFirstOrThrow();
    });
  });

  app.post('/api/impressoras/:id/chave', async (req, reply) => {
    const { empresaId } = requireAdmin(req.ctx);
    const { id } = idSchema.parse(req.params);
    const token = newToken();
    const result = await db.updateTable('impressoras_full')
      .set({ token_hash: hashToken(token), agente_visto_em: null, atualizado_em: new Date() })
      .where('empresa_id', '=', empresaId).where('id', '=', id).returning('id').executeTakeFirst();
    if (!result) throw notFound();
    return reply.header('Cache-Control', 'no-store').send({ id, token });
  });

  app.post('/api/impressoras/:id/teste', async (req, reply) => {
    const contexto = requireAdmin(req.ctx);
    const { id } = idSchema.parse(req.params);
    const { operacaoId } = operationSchema.parse(req.body);
    const { created, ...row } = await enqueuePrint(db, {
      ...contexto, impressoraId: id, operacaoId, quantidade: 1, zpl: testLabel,
    });
    return reply.code(created ? 201 : 200).send(row);
  });

  app.get('/api/impressoras/:id/testes', async (req) => {
    const { empresaId } = requireAdmin(req.ctx);
    const { id } = idSchema.parse(req.params);
    const printer = await db.selectFrom('impressoras_full').select('id')
      .where('empresa_id', '=', empresaId).where('id', '=', id).executeTakeFirst();
    if (!printer) throw notFound();
    await expireDispatches(db, empresaId, { printerId: id });
    return jobsForPrinter(db, empresaId, id).select(printColumns).where('remessa_id', 'is', null)
      .orderBy('criado_em', 'desc').limit(10).execute();
  });

  app.get('/api/remessas-full/:id/etiquetas', async (req) => {
    const { empresaId } = requireEmpresa(req.ctx);
    const { id } = idSchema.parse(req.params);
    const remessa = await loadRemessa(db, empresaId, id);
    if (!remessa.zpl_original) return { blocks: [], totalQuantity: 0 };
    const { blocks, totalQuantity } = prepareLabels(remessa.zpl_original);
    return { blocks: blocks.map(({ index, sku, barcode, description, quantity }) => ({ index, sku, barcode, description, quantity })), totalQuantity };
  });

  app.get('/api/remessas-full/:id/impressoes', async (req) => {
    const { empresaId } = requireEmpresa(req.ctx);
    const { id } = idSchema.parse(req.params);
    await loadRemessa(db, empresaId, id);
    await expireDispatches(db, empresaId, { remessaId: id });
    return db.selectFrom('impressoes_full')
      .innerJoin('impressoras_full', (join) => join.onRef('impressoras_full.id', '=', 'impressoes_full.impressora_id').onRef('impressoras_full.empresa_id', '=', 'impressoes_full.empresa_id'))
      .leftJoin('usuarios', 'usuarios.id', 'impressoes_full.solicitante_id')
      .select([
        'impressoes_full.id', 'impressoes_full.status', 'impressoes_full.quantidade',
        'impressoes_full.criado_em', 'impressoes_full.despachado_em', 'impressoes_full.finalizado_em',
        'impressoes_full.erro', 'impressoras_full.nome as impressora', 'usuarios.nome as solicitante',
        'impressoes_full.reimpressao_de',
      ])
      .where('impressoes_full.empresa_id', '=', empresaId).where('impressoes_full.remessa_id', '=', id)
      .orderBy('impressoes_full.criado_em', 'desc').limit(50).execute();
  });

  app.post('/api/remessas-full/:id/impressoes', async (req, reply) => {
    const context = requireEmpresa(req.ctx);
    const { id: remessaId } = idSchema.parse(req.params);
    const { impressoraId, operacaoId, selecao } = printSchema.parse(req.body);
    const remessa = await loadRemessa(db, context.empresaId, remessaId);
    const parsed = prepareLabels(remessa.zpl_original);
    let zpl: string;
    try {
      zpl = buildFullZplPrint(parsed, selecao);
    } catch (error) {
      if (!(error instanceof FullZplError)) throw error;
      throw new ApiError(422, 'selecao_invalida', error.message);
    }
    const quantidade = selecao?.reduce((total, item) => total + item.quantity, 0) ?? parsed.totalQuantity;
    const { created, ...row } = await enqueuePrint(db, { ...context, remessaId, impressoraId, operacaoId, quantidade, zpl });
    return reply.code(created ? 201 : 200).send(row);
  });

  app.post('/api/remessas-full/:id/impressoes/:trabalhoId/reimprimir', async (req, reply) => {
    const context = requireEmpresa(req.ctx);
    const { id: remessaId, trabalhoId } = idSchema.extend({ trabalhoId: z.string().uuid() }).parse(req.params);
    const { impressoraId, operacaoId } = operationSchema.extend({ impressoraId: z.string().uuid() }).parse(req.body);
    const previous = await db.selectFrom('impressoes_full').select(['zpl', 'quantidade', 'status'])
      .where('empresa_id', '=', context.empresaId).where('remessa_id', '=', remessaId).where('id', '=', trabalhoId).executeTakeFirst();
    if (!previous) throw notFound();
    if (previous.status === 'pendente' || previous.status === 'despachando') throw conflict('Aguarde a conclusão da impressão anterior.');
    const { created, ...row } = await enqueuePrint(db, {
      ...context, impressoraId, remessaId, operacaoId, reimpressaoDe: trabalhoId, quantidade: previous.quantidade, zpl: previous.zpl,
    });
    return reply.code(created ? 201 : 200).send(row);
  });

  app.post('/api/agente-impressao/buscar', async (req, reply) => {
    const token = requireAgentToken(req.headers.authorization);
    const result = await db.transaction().execute(async (trx) => {
      const printer = await printerByToken(trx, token).forUpdate('impressora').executeTakeFirst();
      if (!printer) throw unauthorizedAgent();
      const { id: printerId, empresa_id: companyId } = printer;
      const now = new Date();
      if (!printer.agente_visto_em || now.getTime() - printer.agente_visto_em.getTime() >= 30_000) {
        await trx.updateTable('impressoras_full').set('agente_visto_em', now).where('id', '=', printerId).execute();
      }
      await expireDispatches(trx, companyId, { printerId });
      const busy = await jobsForPrinter(trx, companyId, printerId).select('id').where('status', '=', 'despachando').executeTakeFirst();
      if (busy) return null;
      const job = await jobsForPrinter(trx, companyId, printerId).select(['id', 'zpl'])
        .where('status', '=', 'pendente').orderBy('criado_em').orderBy('id').forUpdate().skipLocked().executeTakeFirst();
      if (!job) return null;
      const recebimentoId = randomUUID();
      await trx.updateTable('impressoes_full').set({ status: 'despachando', despachado_em: now, recebimento_id: recebimentoId })
        .where('empresa_id', '=', companyId).where('id', '=', job.id).execute();
      return { ...job, modo: printer.modo, destino: printer.destino, recebimentoId };
    });
    reply.header('Cache-Control', 'no-store');
    return result ? reply.send(result) : reply.code(204).send();
  });

  app.post('/api/agente-impressao/:id/resultado', async (req) => {
    const token = requireAgentToken(req.headers.authorization);
    const { id } = idSchema.parse(req.params);
    const { recebimentoId, status } = resultSchema.parse(req.body);
    const error = status === 'falhou' ? 'O agente não conseguiu iniciar o envio à impressora.'
      : status === 'indeterminado' ? dispatchMissing : null;
    return db.transaction().execute(async (trx) => {
      const printer = await printerByToken(trx, token).forUpdate('impressora').executeTakeFirst();
      if (!printer) throw unauthorizedAgent();
      const job = await jobsForPrinter(trx, printer.empresa_id, printer.id).select('status')
        .where('id', '=', id).where('recebimento_id', '=', recebimentoId).forUpdate().executeTakeFirst();
      if (!job) throw notFound();
      if (job.status !== status) {
        if (job.status !== 'despachando' && job.status !== 'indeterminado') throw conflict('O trabalho de impressão já foi concluído.');
        await trx.updateTable('impressoes_full').set({ status, erro: error, finalizado_em: new Date() })
          .where('empresa_id', '=', printer.empresa_id).where('id', '=', id).execute();
      }
      return { id, status };
    });
  });
}
