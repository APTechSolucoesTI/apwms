import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEmpresa, requireAdmin, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';

const conferirItemSchema = z.object({
  ok: z.boolean(),
  qtd_coletada: z.coerce.number().nonnegative().optional(),
  observacao: z.string().optional(),
});

const voltarItemSchema = z.object({
  qtd_coletada: z.coerce.number().nonnegative().optional(),
});

const conferirFinalSchema = z.object({
  /**
   * NF do Mercado Livre. É obrigatória para concluir a remessa — é o controle
   * do fluxograma: "NF entregue ao financeiro antes de concluir".
   */
  nf_numero: z.string().trim().min(1, 'Informe o número da NF').optional(),
  nf_data: z.string().trim().optional(),
  observacao: z.string().optional(),
});

export function registerSeparacao(app: FastifyInstance, r: Resources) {
  app.get('/api/separacao/remessa/:id/itens', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const itens = await r.db
      .selectFrom('remessa_itens')
      .selectAll()
      .where('remessa_id', '=', id)
      .orderBy('bin', 'asc')
      .execute();

    // Enriquece com dados do catálogo: foto, formato do produto e componentes do kit.
    const produtoIds = [...new Set(itens.map((i) => i.produto_id).filter((v): v is string => !!v))];
    const produtos = produtoIds.length
      ? await r.db
          .selectFrom('produtos')
          .select(['id', 'imagem_url', 'formato', 'nome', 'gtin', 'modo_separacao', 'orientacao_medida'])
          .where('id', 'in', produtoIds)
          .execute()
      : [];
    const porProduto = new Map(produtos.map((p) => [p.id, p]));

    const kits = produtos.filter((p) => p.formato === 'E');
    const composicoes = kits.length
      ? await r.db
          .selectFrom('produto_composicoes')
          .select(['produto_pai_id', 'componente_id', 'quantidade'])
          .where('produto_pai_id', 'in', kits.map((p) => p.id))
          .execute()
      : [];
    const componentesPorPai = new Map<string, typeof composicoes>();
    for (const composicao of composicoes) {
      const lista = componentesPorPai.get(composicao.produto_pai_id) ?? [];
      lista.push(composicao);
      componentesPorPai.set(composicao.produto_pai_id, lista);
    }
    const filhosIds = [...new Set(composicoes.map((c) => c.componente_id))];
    const filhos = filhosIds.length
      ? await r.db
          .selectFrom('produtos')
          .select(['id', 'codigo', 'nome'])
          .where('id', 'in', filhosIds)
          .execute()
      : [];
    const filhosPorId = new Map(filhos.map((f) => [f.id, f]));

    const enriquecidos = await Promise.all(
      itens.map(async (item) => {
        const produto = item.produto_id ? porProduto.get(item.produto_id) : undefined;
        const componentes = (item.produto_id ? componentesPorPai.get(item.produto_id) : undefined)?.map((c) => ({
          id: c.componente_id,
          sku: filhosPorId.get(c.componente_id)?.codigo ?? null,
          nome: filhosPorId.get(c.componente_id)?.nome ?? null,
          quantidade: Number(c.quantidade ?? 0),
          conferido: false,
        }));
        return {
          ...item,
          imagem_url: produto?.imagem_url ?? null,
          formato: produto?.formato ?? null,
          modo_separacao: produto?.modo_separacao ?? 'unidade',
          orientacao_medida: produto?.orientacao_medida ?? null,
          componentes,
        };
      }),
    );

    return { itens: enriquecidos };
  });

  app.post('/api/separacao/item/:id/conferir', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = conferirItemSchema.parse(req.body);
    const item = await r.db
      .selectFrom('remessa_itens')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    if (!item) throw new ApiError(404, 'not_found', 'Item não encontrado.');
    // qtd_coletada informado = valor absoluto (ex.: metros); ausente = incremento de 1.
    const qtdColetada =
      b.qtd_coletada !== undefined ? b.qtd_coletada : Number(item.qtd_coletada ?? 0) + (b.ok ? 1 : 0);
    const status = qtdColetada >= item.qtd_confirmada ? 'conferido' : b.ok ? 'coletado' : 'erro';
    const atualizado = await r.db
      .updateTable('remessa_itens')
      .set({ qtd_coletada: qtdColetada, status_item: status, atualizado_em: new Date() })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    // Painel e coletores acompanham a separação em tempo real.
    r.io.to(`remessa:${item.remessa_id}`).emit('separacao:item-conferido', {
      remessa_id: item.remessa_id,
      item_id: id,
      ok: b.ok,
      qtd_coletada: qtdColetada,
      status_item: status,
    });
    r.io.to(`empresa:${c.empresaId}`).emit('separacao:progresso', {
      remessa_id: item.remessa_id,
      item_id: id,
      status_item: status,
    });
    return { item: atualizado };
  });

  app.post('/api/separacao/item/:id/voltar', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = voltarItemSchema.parse(req.body);
    const atualizado = await r.db
      .updateTable('remessa_itens')
      .set({ qtd_coletada: b.qtd_coletada, status_item: 'pendente', atualizado_em: new Date() })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    if (!atualizado) throw new ApiError(404, 'not_found', 'Item não encontrado.');
    return { item: atualizado };
  });

  app.post('/api/separacao/remessa/:id/conferir-final', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = conferirFinalSchema.parse(req.body);
    const itens = await r.db.selectFrom('remessa_itens').selectAll().where('remessa_id', '=', id).execute();
    const pendentes = itens.filter(
      (i) => Number(i.qtd_coletada ?? 0) < Number(i.qtd_confirmada ?? 0) || i.status_item === 'erro',
    );
    if (pendentes.length > 0)
      throw new ApiError(409, 'conferencia_incompleta', `Existem ${pendentes.length} item(ns) não conferido(s).`);
    const remessa = await r.db
      .updateTable('remessas_full')
      .set({
        status_wms: 'conferido',
        nf_numero: b.nf_numero ?? null,
        nf_data: b.nf_data ? new Date(b.nf_data) : null,
        observacao: b.observacao ?? null,
        atualizado_em: new Date(),
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    // Iniciar o job de baixa de estoque no Bling (controle de estoque puro).
    await r.queues['wms-separacao'].add('baixa-estoque', { remessaId: id, empresaId: c.empresaId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });
    r.io.to(`empresa:${c.empresaId}`).emit('remessa:atualizada', {
      remessa_id: id,
      status_wms: 'conferido',
    });
    return { remessa };
  });

  app.post('/api/separacao/remessa/:id/concluir', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const remessa = await r.db.selectFrom('remessas_full').selectAll().where('id', '=', id).executeTakeFirst();
    if (!remessa) throw new ApiError(404, 'not_found', 'Remessa não encontrada.');
    if (remessa.status_wms !== 'conferido')
      throw new ApiError(409, 'nao_conferido', 'A remessa precisa ser conferida antes de concluir.');
    // Controle do fluxograma: a NF do ML precisa estar registrada antes de
    // concluir, para o financeiro receber a nota junto com o estoque baixado.
    if (!remessa.nf_numero)
      throw new ApiError(
        409,
        'nf_ausente',
        'Registre o número da NF do Mercado Livre antes de concluir a remessa.',
      );
    const atualizado = await r.db
      .updateTable('remessas_full')
      .set({ status_wms: 'concluido', atualizado_em: new Date() })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirst();
    r.io.to(`empresa:${c.empresaId}`).emit('remessa:atualizada', {
      remessa_id: id,
      status_wms: 'concluido',
    });
    return { remessa: atualizado };
  });
}
