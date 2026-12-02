import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import type { WorkerContext } from '../context.js';

type JobData = {
  eventId: string;
  event: string;
  data: unknown;
  empresaId: string | null;
  integracaoId?: string | null;
};

const idProduto = z.number().int().positive().safe();
const produtoSchema = z.object({ id: idProduto });
const saldoSchema = z.object({ produto: produtoSchema });

export async function handleWebhookBling(ctx: WorkerContext, job: { data: JobData }) {
  const { event, data, eventId, empresaId, integracaoId } = job.data;
  if (!empresaId || !integracaoId) throw new UnrecoverableError('Evento Bling sem conexão identificada.');

  const sync = await ctx.db.selectFrom('integracao_bling').select('id')
    .where('id', '=', integracaoId)
    .where('empresa_id', '=', empresaId)
    .where('encrypted_access_token', 'is not', null)
    .executeTakeFirst();

  const receipt = ctx.db.updateTable('webhook_events')
    .where('provedor', '=', 'bling').where('empresa_id', '=', empresaId)
    .where('event_id', '=', eventId).where('processado_em', 'is', null);

  try {
    if (!sync) throw new UnrecoverableError('Conexão Bling indisponível.');
    const [recurso, acao] = event.split('.');
    if (recurso === 'product' || recurso === 'stock' || recurso === 'virtual_stock') {
      if (!['created', 'updated', 'deleted'].includes(acao ?? '')) {
        throw new UnrecoverableError('Ação Bling desconhecida.');
      }
      const produto = recurso === 'product' ? produtoSchema.safeParse(data) : saldoSchema.safeParse(data);
      if (!produto.success) throw new UnrecoverableError('Evento Bling sem identificador de produto válido.');
      const produtoBlingId = 'id' in produto.data ? produto.data.id : produto.data.produto.id;
      const modo = recurso === 'product' ? 'produto' : 'saldo';
      await ctx.queues['wms-sync-bling'].add('sync', {
        empresaId, integracaoId, produtoBlingId, modo, verificarExclusao: acao === 'deleted',
      }, {
        jobId: 'bling-event-' + eventId,
        attempts: 3,
        backoff: { type: 'bling' },
        deduplication: {
          id: modo + '-' + integracaoId + '-' + produtoBlingId,
          keepLastIfActive: true,
        },
      });
    }
    await receipt.set((eb) => ({
      processado_em: new Date(), erro: null, tentativas: eb('tentativas', '+', 1),
    })).execute();
  } catch (error) {
    await receipt.set((eb) => ({
      erro: error instanceof UnrecoverableError ? error.message : 'Não foi possível encaminhar o evento.',
      tentativas: eb('tentativas', '+', 1),
    })).execute();
    throw error;
  }
}
