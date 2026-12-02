import type { WorkerContext } from '../context.js';

export async function handleWebhookMl(ctx: WorkerContext, job: { data: { eventId: string; empresaId?: string | null } }) {
  const { eventId, empresaId } = job.data;
  if (!empresaId) return;
  // Operações FBM recebidas por webhook nunca alteram etapas de uma remessa local.
  await ctx.db.updateTable('webhook_events')
    .set({ erro: 'Notificação recebida. Operação ainda não reconciliada com a API do Mercado Livre.' })
    .where('empresa_id', '=', empresaId)
    .where('provedor', '=', 'ml')
    .where('event_id', '=', eventId)
    .where('processado_em', 'is', null)
    .execute();
}
