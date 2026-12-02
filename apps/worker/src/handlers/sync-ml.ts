import type { WorkerContext } from '../context.js';

/** Encerra jobs legados até existir contrato de consulta das remessas planejadas. */
export async function handleSyncMl(ctx: WorkerContext, job: { data?: { empresaId?: string } }) {
  ctx.log.info({ empresaId: job.data?.empresaId }, 'Sincronização Full aguarda recurso oficial de planejamento.');
  return { ignorado: true, motivo: 'planejamento_full_indisponivel' };
}
