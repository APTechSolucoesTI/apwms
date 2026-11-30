import type { WorkerContext } from '../context.js';
import { blingProductPayloadSchema, blingStockPayloadSchema } from '@wms/shared';

type JobData = {
  eventId: string;
  event: string;
  companyId: string;
  data: unknown;
  empresaId: string | null;
  /** Conexão Bling de origem: cada unidade da Nadel tem o seu catálogo. */
  integracaoId?: string | null;
};

export async function handleWebhookBling(ctx: WorkerContext, job: { data: JobData }) {
  const { event, data, eventId, empresaId, integracaoId } = job.data;

  const [recurso = '', acao = ''] = event.split('.');

  if (recurso === 'product') {
    await aplicarProduto(ctx, acao, data, empresaId, integracaoId ?? null);
  } else if (recurso === 'stock') {
    await aplicarEstoque(ctx, acao, data, empresaId, integracaoId ?? null);
  } else if (recurso === 'virtual_stock') {
    await aplicarEstoqueVirtual(ctx, data, empresaId, integracaoId ?? null);
  }

  const empresa = await resolverEmpresa(ctx, empresaId);
  if (empresa) {
    // Avisa o painel: o catálogo/estoque mudou no Bling.
    ctx.io.to(`empresa:${empresa}`).emit('sync:bling', { event });
  }

  if (empresaId) {
    await ctx.db
      .updateTable('webhook_events')
      .set({ processado_em: new Date(), erro: null })
      .where('provedor', '=', 'bling')
      .where('event_id', '=', eventId)
      .execute()
      .catch(() => undefined);
  }
}

async function resolverEmpresa(ctx: WorkerContext, empresaId: string | null): Promise<string | null> {
  if (empresaId) return empresaId;
  const empresa = await ctx.db.selectFrom('empresas').select('id').limit(1).executeTakeFirst();
  return empresa?.id ?? null;
}

async function aplicarProduto(
  ctx: WorkerContext,
  acao: string,
  data: unknown,
  empresaId: string | null,
  integracaoId: string | null,
) {
  const empresa = await resolverEmpresa(ctx, empresaId);
  if (!empresa) return;
  const payload = blingProductPayloadSchema.safeParse(data);
  if (!payload.success) return;
  const produto = payload.data;

  if (acao === 'deleted') {
    await ctx.db
      .updateTable('produtos')
      .set({ situacao: 'I', atualizado_em: new Date() })
      .where('empresa_id', '=', empresa)
      .where('integracao_id', '=', integracaoId)
      .where('id_bling', '=', produto.id)
      .execute();
    return;
  }

  const existente = await ctx.db
    .selectFrom('produtos')
    .select('id')
    .where('empresa_id', '=', empresa)
    .where('integracao_id', '=', integracaoId)
    .where('id_bling', '=', produto.id)
    .executeTakeFirst();

  const valores = {
    codigo: produto.codigo?.trim() || `BLING-${produto.id}`,
    nome: produto.nome ?? 'Produto',
    tipo: produto.tipo ?? 'P',
    situacao: produto.situacao ?? 'A',
    formato: produto.formato ?? 'S',
    unidade: produto.unidade ?? null,
    preco: produto.preco ?? null,
    categoria_id: produto.categoria?.id ?? null,
    descricao_curta: produto.descricaoCurta ?? null,
    descricao_complementar: produto.descricaoComplementar ?? null,
    atualizado_em: new Date(),
  };

  if (existente) {
    await ctx.db.updateTable('produtos').set(valores).where('id', '=', existente.id).execute();
  } else {
    await ctx.db
      .insertInto('produtos')
      .values({ empresa_id: empresa, integracao_id: integracaoId, id_bling: produto.id, ...valores })
      .execute();
  }
}

async function aplicarEstoque(
  ctx: WorkerContext,
  acao: string,
  data: unknown,
  empresaId: string | null,
  integracaoId: string | null,
) {
  const empresa = await resolverEmpresa(ctx, empresaId);
  if (!empresa) return;
  const payload = blingStockPayloadSchema.safeParse(data);
  if (!payload.success) return;
  const estoque = payload.data;

  await ctx.db
    .updateTable('produtos')
    .set({
      saldo_fisico: estoque.saldoFisicoTotal ?? 0,
      saldo_virtual: estoque.saldoVirtualTotal ?? 0,
      atualizado_em: new Date(),
    })
    .where('empresa_id', '=', empresa)
    .where('integracao_id', '=', integracaoId)
    .where('id_bling', '=', estoque.produto.id)
    .execute();
}

async function aplicarEstoqueVirtual(
  ctx: WorkerContext,
  data: unknown,
  empresaId: string | null,
  integracaoId: string | null,
) {
  const empresa = await resolverEmpresa(ctx, empresaId);
  if (!empresa) return;
  const payload = data as {
    produto?: { id: number };
    saldoFisicoTotal?: number;
    saldoVirtualTotal?: number;
    vinculoComplexo?: boolean;
  };
  if (!payload?.produto?.id) return;

  if (payload.vinculoComplexo) {
    // Mais de 200 produtos vinculados: a API deve ser consultada para obter os saldos.
    ctx.log.warn({ produtoId: payload.produto.id }, 'Vínculo complexo de estoque virtual; re-sync recomendado.');
    return;
  }

  await ctx.db
    .updateTable('produtos')
    .set({
      saldo_fisico: payload.saldoFisicoTotal ?? 0,
      saldo_virtual: payload.saldoVirtualTotal ?? 0,
      atualizado_em: new Date(),
    })
    .where('empresa_id', '=', empresa)
    .where('integracao_id', '=', integracaoId)
    .where('id_bling', '=', payload.produto.id)
    .execute();
}
