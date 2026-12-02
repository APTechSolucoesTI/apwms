import type { WorkerContext } from '../context.js';

type JobData = { remessaId: string; empresaId: string };

// Consome jobs já enfileirados. Pelo fluxo S4-F1, o financeiro lança o
// estoque com base na NF do Mercado Livre.
export async function handleBaixaEstoque(ctx: WorkerContext, job: { data: JobData }) {
  const { remessaId, empresaId } = job.data;
  ctx.log.warn({ remessaId, empresaId }, 'Baixa automática Full desativada. Job legado ignorado.');
}
