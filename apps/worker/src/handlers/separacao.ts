import type { WorkerContext } from '../context.js';

type JobData = {
  acao: 'conferir-item' | 'voltar-item' | 'conferir-final' | 'concluir';
  remessaId?: string;
  itemId?: string;
  ok?: boolean;
  qtdColetada?: number;
  nfNumero?: string;
  nfData?: string;
  usuarioId?: string;
  empresaId: string;
};

/**
 * Confirmação final: só libera a remessa quando TODOS os itens foram conferidos
 * com a quantidade confirmada. É o controle obrigatório do fluxograma
 * ("conferência da lista antes de emitir a nota").
 */
export async function handleSeparacao(ctx: WorkerContext, job: { data: JobData }) {
  const dados = job.data;

  switch (dados.acao) {
    case 'conferir-item':
      return conferirItem(ctx, dados);
    case 'voltar-item':
      return voltarItem(ctx, dados);
    case 'conferir-final':
      return conferirFinal(ctx, dados);
    case 'concluir':
      return concluir(ctx, dados);
    default:
      throw new Error(`Ação de separação desconhecida: ${String(dados.acao)}`);
  }
}

async function conferirItem(ctx: WorkerContext, dados: JobData) {
  if (!dados.itemId) throw new Error('conferir-item exige itemId.');
  const item = await ctx.db
    .selectFrom('remessa_itens')
    .selectAll()
    .where('id', '=', dados.itemId)
    .executeTakeFirst();
  if (!item) throw new Error('Item não encontrado.');

  const qtdColetada = Math.max(0, (dados.qtdColetada ?? item.qtd_coletada) + (dados.ok ? 1 : 0));
  const status =
    qtdColetada >= Number(item.qtd_confirmada ?? 0)
      ? 'conferido'
      : dados.ok
        ? 'coletado'
        : 'erro';

  const salvo = await ctx.db
    .updateTable('remessa_itens')
    .set({ qtd_coletada: qtdColetada, status_item: status, atualizado_em: new Date() })
    .where('id', '=', dados.itemId)
    .returningAll()
    .executeTakeFirst();
  return { item: salvo };
}

async function voltarItem(ctx: WorkerContext, dados: JobData) {
  if (!dados.itemId) throw new Error('voltar-item exige itemId.');
  const salvo = await ctx.db
    .updateTable('remessa_itens')
    .set({
      qtd_coletada: dados.qtdColetada ?? 0,
      status_item: 'pendente',
      atualizado_em: new Date(),
    })
    .where('id', '=', dados.itemId)
    .returningAll()
    .executeTakeFirst();
  return { item: salvo };
}

async function conferirFinal(ctx: WorkerContext, dados: JobData) {
  if (!dados.remessaId) throw new Error('conferir-final exige remessaId.');
  const itens = await ctx.db
    .selectFrom('remessa_itens')
    .selectAll()
    .where('remessa_id', '=', dados.remessaId)
    .execute();

  const divergentes = itens.filter(
    (item) => Number(item.qtd_coletada ?? 0) < Number(item.qtd_confirmada ?? 0) || item.status_item === 'erro',
  );
  if (divergentes.length) {
    await ctx.db
      .updateTable('remessas_full')
      .set({ status_wms: 'separando', atualizado_em: new Date() })
      .where('id', '=', dados.remessaId)
      .execute();
    throw new Error(
      `Conferência incompleta: ${divergentes.length} item(ns) ainda divergem da lista do Mercado Livre.`,
    );
  }

  const remessa = await ctx.db
    .updateTable('remessas_full')
    .set({
      status_wms: 'conferido',
      nf_numero: dados.nfNumero ?? null,
      nf_data: dados.nfData ? new Date(dados.nfData) : new Date(),
      atualizado_em: new Date(),
    })
    .where('id', '=', dados.remessaId)
    .returningAll()
    .executeTakeFirst();

  await ctx.db
    .insertInto('auditoria')
    .values({
      empresa_id: dados.empresaId,
      usuario_id: dados.usuarioId ?? null,
      acao: 'separacao.conferida',
      entidade_tipo: 'remessa',
      entidade_id: dados.remessaId,
      metadados: { nf_numero: dados.nfNumero ?? null, itens: itens.length },
    })
    .execute();

  return { remessa };
}

async function concluir(ctx: WorkerContext, dados: JobData) {
  if (!dados.remessaId) throw new Error('concluir exige remessaId.');
  const remessa = await ctx.db
    .selectFrom('remessas_full')
    .selectAll()
    .where('id', '=', dados.remessaId)
    .executeTakeFirst();
  if (!remessa) throw new Error('Remessa não encontrada.');
  if (remessa.status_wms !== 'conferido')
    throw new Error('A remessa precisa estar conferida antes de concluir.');
  if (!remessa.nf_numero)
    throw new Error('A NF do Mercado Livre é obrigatória antes de concluir a remessa.');

  const salvo = await ctx.db
    .updateTable('remessas_full')
    .set({ status_wms: 'concluido', atualizado_em: new Date() })
    .where('id', '=', dados.remessaId)
    .returningAll()
    .executeTakeFirst();

  await ctx.db
    .insertInto('auditoria')
    .values({
      empresa_id: dados.empresaId,
      usuario_id: dados.usuarioId ?? null,
      acao: 'separacao.concluida',
      entidade_tipo: 'remessa',
      entidade_id: dados.remessaId,
      metadados: { nf_numero: remessa.nf_numero },
    })
    .execute();

  return { remessa: salvo };
}
