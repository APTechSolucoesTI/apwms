import type { WorkerContext } from '../context.js';
import { BlingClient, BlingApiError, readBlingAuth } from '../integrations/bling-client.js';

type JobData = { remessaId: string; empresaId: string };

/**
 * Controle de estoque puro: ao concluir a separação Full, lança saídas no Bling
 * por item coletado, descontando o saldo físico dos depósitos.
 */
export async function handleBaixaEstoque(ctx: WorkerContext, job: { data: JobData }) {
  const { remessaId, empresaId } = job.data;
  const auth = await readBlingAuth(ctx.db, empresaId, ctx.env.CREDENTIALS_ENCRYPTION_KEY);
  if (!auth) throw new Error('Integração Bling não conectada.');
  const bling = new BlingClient(ctx.db, auth, auth.clientSecret, ctx.env.CREDENTIALS_ENCRYPTION_KEY);

  const remessa = await ctx.db
    .selectFrom('remessas_full')
    .selectAll()
    .where('id', '=', remessaId)
    .where('empresa_id', '=', empresaId)
    .executeTakeFirst();
  if (!remessa) throw new Error('Remessa não encontrada.');
  if (remessa.status_wms !== 'conferido') throw new Error('Remessa não está conferida.');

  const itens = await ctx.db.selectFrom('remessa_itens').selectAll().where('remessa_id', '=', remessaId).execute();
  const depositos = await ctx.db.selectFrom('depositos').selectAll().where('empresa_id', '=', empresaId).execute();
  const depositoPadrao = depositos.find((d) => d.padrao) ?? depositos[0];
  if (!depositoPadrao) throw new Error('Cadastre ao menos um depósito.');

  for (const item of itens ?? []) {
    const qtd = Number(item.qtd_coletada ?? 0);
    if (!qtd) continue;
    const produto = item.produto_id
      ? await ctx.db.selectFrom('produtos').selectAll().where('id', '=', item.produto_id).executeTakeFirst()
      : null;
    if (!produto?.id_bling) continue;
    try {
      await bling.request('/estoques', {
        method: 'POST',
        body: {
          operacao: 'S',
          quantidade: qtd,
          produto: { id: produto.id_bling },
          deposito: { id: depositoPadrao.id },
          observacoes: `Saída WMS Full remessa ${remessa.id_remessa_ml}`,
        },
      });
    } catch (error) {
      if (error instanceof BlingApiError && error.statusCode === 409)
        throw error; // saldo insuficiente: não prosseguir sem resolução
      throw error;
    }
  }

  await ctx.db
    .updateTable('remessas_full')
    .set({ status_wms: 'concluido', atualizado_em: new Date() })
    .where('id', '=', remessaId)
    .execute();

  ctx.log.info({ remessaId, empresaId, itens: itens?.length }, 'Baixa de estoque concluída no Bling');
  ctx.io.to(`empresa:${empresaId}`).emit('remessa:atualizada', {
    remessa_id: remessaId,
    status_wms: 'concluido',
  });
  ctx.io.to(`empresa:${empresaId}`).emit('sync:bling', { estoque: 'baixado' });
}
