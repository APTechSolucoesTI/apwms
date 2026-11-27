import type { WorkerContext } from '../context.js';

type JobData = {
  eventId: string;
  topic?: string;
  resource?: string;
  userId?: string | number;
  empresaId: string | null;
  payload?: unknown;
};

/**
 * Tópicos do Mercado Livre ligados a operações de estoque do seller.
 * "fbm_stock_operations" é o tópico documentado para operações de estoque;
 * variações ("stock", "inbound") são aceitas para robustez.
 */
const TOPICOS_ESTOQUE = ['fbm_stock_operations', 'stock', 'inbound', 'stock_operations'];

export async function handleWebhookMl(ctx: WorkerContext, job: { data: JobData }) {
  const { topic, resource, eventId, empresaId } = job.data;
  if (topic && !TOPICOS_ESTOQUE.includes(topic)) {
    ctx.log.debug({ topic }, 'Tópico ML ignorado');
    return;
  }

  const empresa = empresaId ?? (await ctx.db.selectFrom('empresas').select('id').limit(1).executeTakeFirst())?.id ?? null;
  if (!empresa || !resource) return;

  // O recurso tem o formato /stock/fulfillment/operations/{id}
  const operacaoId = resource.split('/').filter(Boolean).pop();
  if (!operacaoId) return;

  const remessa = await ctx.db
    .selectFrom('remessas_full')
    .select('id')
    .where('empresa_id', '=', empresa)
    .where('id_remessa_ml', '=', operacaoId)
    .executeTakeFirst();

  if (remessa) {
    await ctx.db
      .updateTable('remessas_full')
      .set({ status: 'atualizado', atualizado_em: new Date() })
      .where('id', '=', remessa.id)
      .execute();
  }

  await ctx.db
    .updateTable('webhook_events')
    .set({ processado_em: new Date(), erro: null })
    .where('provedor', '=', 'ml')
    .where('event_id', '=', eventId)
    .execute()
    .catch(() => undefined);
}
