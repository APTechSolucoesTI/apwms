import type { WorkerContext } from '../context.js';

type JobData = { remessaId: string; empresaId: string };

/** Consume legacy jobs without attempting to download undocumented inbound labels. */
export async function handleImprimirEtiquetas(ctx: WorkerContext, job: { data: JobData }) {
  ctx.log.info({ remessaId: job.data.remessaId }, 'Etiquetas Full disponíveis no Seller Center.');
  return { baixado: false, motivo: 'etiquetas_seller_center' };
}
