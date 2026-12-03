import { sql } from '@wms/db';
import { blingCatalogWebhookEventSchema } from '@wms/shared';
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import type { WorkerContext } from '../context.js';

type Recebimento = {
  id: string;
  event: string;
  payload: unknown;
  empresa_id: string;
  integracao_id: string | null;
  encaminhado_em: Date | null;
  tentativas: number;
};

type JobIngress = {
  receiptId?: string;
  eventId?: string;
  empresaId?: string | null;
  integracaoId?: string | null;
};

const MAX_TENTATIVAS_WEBHOOK_BLING = 3;

const idProduto = z.number().int().positive().safe();
const produtoSchema = z.object({ id: idProduto });
const eventoComProdutoSchema = z.object({ produto: produtoSchema, vinculoComplexo: z.boolean().optional() });
const colunasRecebimento = ['id', 'event', 'payload', 'empresa_id', 'integracao_id', 'encaminhado_em', 'tentativas'] as const;

function recebimentosPendentes(ctx: WorkerContext) {
  return ctx.db.selectFrom('webhook_events').select(colunasRecebimento)
    .where('provedor', '=', 'bling').where('integracao_id', 'is not', null)
    .where('processado_em', 'is', null).where('falhou_em', 'is', null);
}

function atualizarRecebimentoBling(ctx: WorkerContext, id: string, empresaId: string, integracaoId: string) {
  return ctx.db.updateTable('webhook_events')
    .where('id', '=', id).where('provedor', '=', 'bling').where('empresa_id', '=', empresaId)
    .where('integracao_id', '=', integracaoId)
    .where('processado_em', 'is', null).where('falhou_em', 'is', null);
}

async function produtoDoEvento(ctx: WorkerContext, recibo: Recebimento): Promise<number | undefined> {
  if (recibo.event.startsWith('product.')) return produtoSchema.safeParse(recibo.payload).data?.id;
  const vinculado = eventoComProdutoSchema.safeParse(recibo.payload).data?.produto.id;
  if (vinculado !== undefined) return vinculado;
  if (recibo.event !== 'product_supplier.deleted' || !recibo.integracao_id) return;

  // O Bling inclui somente o ID do vínculo ao excluir um fornecedor de produto.
  const vinculo = produtoSchema.safeParse(recibo.payload).data;
  if (!vinculo) return;
  const anterior = await ctx.db.selectFrom('webhook_events').select('payload')
    .where('provedor', '=', 'bling').where('empresa_id', '=', recibo.empresa_id)
    .where('integracao_id', '=', recibo.integracao_id)
    .where('event', 'in', ['product_supplier.created', 'product_supplier.updated'])
    .where(sql<string>`payload->>'id'`, '=', String(vinculo.id))
    .orderBy('date', 'desc').executeTakeFirst();
  return eventoComProdutoSchema.safeParse(anterior?.payload).data?.produto.id;
}

async function encaminharRecebimento(ctx: WorkerContext, recibo: Recebimento, recuperar = false) {
  const { id, empresa_id: empresaId, integracao_id: integracaoId } = recibo;
  if (!integracaoId) return;
  const atualizar = atualizarRecebimentoBling(ctx, id, empresaId, integracaoId);
  const fila = ctx.queues['wms-sync-bling'];
  const jobId = 'bling-event-' + id;
  const existente = recuperar ? await fila.getJob(jobId) : undefined;
  const estado = existente ? await existente.getState() : 'unknown';

  if (recuperar && recibo.tentativas >= MAX_TENTATIVAS_WEBHOOK_BLING && ['unknown', 'failed', 'completed'].includes(estado)) {
    await atualizar.set({
      falhou_em: new Date(), erro: sql<string>`coalesce(erro, 'Processamento interrompido após o limite de tentativas.')`,
    }).execute();
    return;
  }

  if ((estado === 'failed' || estado === 'completed') && existente) {
    // Um job interrompido pelo Redis pode chegar a failed antes de consumir o limite persistido.
    await existente.retry(estado, { resetAttemptsMade: true, resetAttemptsStarted: true }).catch(async (error) => {
      if ((await existente.getState()) === estado) throw error;
    });
  } else if (estado === 'unknown') {
    const estoque = recibo.event.startsWith('stock.') || recibo.event.startsWith('virtual_stock.');
    const produtoBlingId = blingCatalogWebhookEventSchema.safeParse(recibo.event).success
      ? await produtoDoEvento(ctx, recibo) : undefined;
    if (!produtoBlingId) {
      const erro = recibo.event === 'product_supplier.deleted'
        ? 'O vínculo excluído não tem um produto identificado no histórico de eventos.'
        : 'Evento Bling sem recurso, ação ou identificador de produto reconhecido.';
      await atualizar.set({ erro, falhou_em: new Date() }).execute();
      return;
    }
    // Um hash órfão impede o BullMQ de recriar o job com o mesmo ID.
    if (existente) await existente.remove();
    const saldoVinculado = recibo.event === 'virtual_stock.updated'
      && eventoComProdutoSchema.safeParse(recibo.payload).data?.vinculoComplexo === true;
    await fila.add('sync', {
      empresaId, integracaoId, produtoBlingId, webhookId: id, modo: estoque ? 'saldo' : 'produto',
      verificarExclusao: recibo.event === 'product.deleted', saldoVinculado,
    }, { jobId, attempts: MAX_TENTATIVAS_WEBHOOK_BLING, backoff: { type: 'bling' } });
  }

  if (!recibo.encaminhado_em) {
    await atualizar.where('encaminhado_em', 'is', null).set({ encaminhado_em: new Date() }).execute();
  }
}

export async function handleWebhookBling(ctx: WorkerContext, job: { data: JobIngress }) {
  let { receiptId } = job.data;
  const { eventId, empresaId, integracaoId } = job.data;
  if (!receiptId && eventId && empresaId && integracaoId) {
    // Compatibilidade com o job anterior à migration. O payload vem sempre do recebimento gravado.
    const vinculado = await ctx.db.updateTable('webhook_events')
      .set({ integracao_id: integracaoId, tentativas: 0 })
      .where('provedor', '=', 'bling').where('empresa_id', '=', empresaId).where('event_id', '=', eventId)
      .where('event', 'in', blingCatalogWebhookEventSchema.options)
      .where('integracao_id', 'is', null).where('processado_em', 'is', null).where('falhou_em', 'is', null)
      .where((eb) => eb.exists(eb.selectFrom('integracao_bling').select('id')
        .where('id', '=', integracaoId).where('empresa_id', '=', empresaId)))
      .returning('id').executeTakeFirst();
    receiptId = vinculado?.id ?? (await recebimentosPendentes(ctx).where('event_id', '=', eventId)
      .where('empresa_id', '=', empresaId).where('integracao_id', '=', integracaoId).executeTakeFirst())?.id;
  }
  if (!receiptId) return;
  const recibo = await recebimentosPendentes(ctx).where('id', '=', receiptId).executeTakeFirst();
  if (recibo) await encaminharRecebimento(ctx, recibo);
}

export async function recuperarWebhooksBling(ctx: WorkerContext) {
  let ultimoId: string | undefined;
  for (;;) {
    const lote = await recebimentosPendentes(ctx).$if(ultimoId !== undefined, (qb) => qb.where('id', '>', ultimoId!))
      .orderBy('id').limit(100).execute();
    for (const recibo of lote) await encaminharRecebimento(ctx, recibo, true);
    ultimoId = lote.at(-1)?.id;
    if (lote.length < 100) return;
  }
}

export async function aplicarRecebimentoBling<T>(
  ctx: WorkerContext, id: string, empresaId: string, integracaoId: string, aplicar: () => Promise<T>,
): Promise<T | undefined> {
  const atualizar = atualizarRecebimentoBling(ctx, id, empresaId, integracaoId);
  const tentativa = await atualizar.where('tentativas', '<', MAX_TENTATIVAS_WEBHOOK_BLING)
    .set((eb) => ({
      tentativas: eb('tentativas', '+', 1),
      encaminhado_em: sql<Date>`coalesce(encaminhado_em, now())`,
    })).returning('tentativas').executeTakeFirst();
  if (!tentativa) {
    await atualizar.where('tentativas', '>=', MAX_TENTATIVAS_WEBHOOK_BLING).set({
      falhou_em: new Date(), erro: sql<string>`coalesce(erro, 'Processamento interrompido após o limite de tentativas.')`,
    }).execute();
    return;
  }

  try {
    const resultado = await aplicar();
    await atualizar.set({ processado_em: new Date(), erro: null }).execute();
    return resultado;
  } catch (error) {
    const terminal = error instanceof UnrecoverableError || tentativa.tentativas >= MAX_TENTATIVAS_WEBHOOK_BLING;
    await atualizar.set({
      falhou_em: terminal ? new Date() : null,
      erro: error instanceof UnrecoverableError ? error.message : 'Não foi possível aplicar o evento do Bling.',
    }).execute();
    if (terminal && !(error instanceof UnrecoverableError)) throw new UnrecoverableError('Limite de tentativas do evento Bling atingido.');
    throw error;
  }
}
