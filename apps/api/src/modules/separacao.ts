import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEmpresa, requireAdmin, ApiError, notFound } from '../authz/context.js';
import type { Resources } from './resources.js';

const conferirItemSchema = z.object({
  ok: z.boolean(),
  qtd_coletada: z.coerce.number().nonnegative().optional(),
  observacao: z.string().trim().max(500).optional(),
});

const voltarItemSchema = z.object({
  qtd_coletada: z.coerce.number().nonnegative().optional(),
});

const conferirFinalSchema = z.object({
  nf_numero: z.string().trim().min(1, 'Informe o número da NF').optional(),
  nf_data: z.string().trim().optional(),
  observacao: z.string().optional(),
});

function remessaDaEmpresa(db: Resources['db'], empresaId: string) {
  return db.selectFrom('remessas_full').where('empresa_id', '=', empresaId);
}

function separacaoAberta(status: string) {
  return status === 'rascunho' || status === 'separando';
}

async function bloquearItem(db: Resources['db'], empresaId: string, id: string) {
  // Todas as mutações da separação bloqueiam primeiro a remessa. Assim a
  // conferência final e as correções de quantidades não passam uma pela outra.
  const remessa = await remessaDaEmpresa(db, empresaId)
    .select(['id', 'status_wms'])
    .where('id', '=', db.selectFrom('remessa_itens').select('remessa_id').where('id', '=', id))
    .forUpdate()
    .executeTakeFirst();
  if (!remessa) throw notFound();
  if (!separacaoAberta(remessa.status_wms)) {
    throw new ApiError(409, 'separacao_fechada', 'A remessa não está aberta para separação.');
  }
  const item = await db.selectFrom('remessa_itens')
    .selectAll()
    .where('id', '=', id)
    .where('remessa_id', '=', remessa.id)
    .forUpdate()
    .executeTakeFirst();
  if (!item) throw notFound();
  return item;
}

async function exigirItensConferidos(db: Resources['db'], remessaId: string) {
  const itens = await db.selectFrom('remessa_itens')
    .select(['qtd_coletada', 'qtd_confirmada', 'status_item'])
    .where('remessa_id', '=', remessaId)
    .forUpdate()
    .execute();
  if (!itens.length) throw new ApiError(409, 'remessa_sem_itens', 'A remessa não tem itens para conferir.');
  const pendentes = itens.filter(
    (item) => Number(item.qtd_coletada) !== Number(item.qtd_confirmada) || item.status_item !== 'conferido',
  );
  if (pendentes.length) {
    throw new ApiError(409, 'conferencia_incompleta', `Existem ${pendentes.length} item(ns) não conferido(s).`);
  }
}

export function registerSeparacao(app: FastifyInstance, r: Resources) {
  app.get('/api/separacao/remessa/:id/itens', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const remessa = await remessaDaEmpresa(r.db, c.empresaId).select('id').where('id', '=', id).executeTakeFirst();
    if (!remessa) throw notFound();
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
          .where('empresa_id', '=', c.empresaId)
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
          .select(['id', 'codigo', 'nome', 'gtin'])
          .where('id', 'in', filhosIds)
          .where('empresa_id', '=', c.empresaId)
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
          gtin: filhosPorId.get(c.componente_id)?.gtin ?? null,
          quantidade: Number(c.quantidade ?? 0),
          conferido: false,
        }));
        return {
          ...item,
          ean: item.ean || produto?.gtin || null,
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
    const atualizado = await r.db.transaction().execute(async (trx) => {
      const item = await bloquearItem(trx, c.empresaId, id);
      const atual = Number(item.qtd_coletada);
      const esperada = Number(item.qtd_confirmada);
      const reconferindo = atual > 0 && atual === esperada && item.status_item !== 'conferido';
      // Leituras unitárias incrementam um. A metragem informa o valor absoluto.
      const quantidade = b.ok ? (b.qtd_coletada ?? (reconferindo ? atual : atual + 1)) : atual;
      if (b.ok && quantidade > esperada) {
        throw new ApiError(409, 'quantidade_excedida', 'A quantidade coletada excede a da lista.');
      }
      const status = !b.ok ? 'erro' : quantidade === esperada ? 'conferido' : 'coletado';
      if (b.observacao) {
        await trx.insertInto('auditoria').values({
          empresa_id: c.empresaId,
          usuario_id: c.userId,
          acao: 'separacao.item.observacao',
          entidade_tipo: 'remessa_item',
          entidade_id: id,
          metadados: { remessa_id: item.remessa_id, observacao: b.observacao, qtd_coletada: quantidade, status_item: status },
        }).execute();
      }
      return trx.updateTable('remessa_itens')
        .set({ qtd_coletada: quantidade, status_item: status, atualizado_em: new Date() })
        .where('id', '=', id)
        .where('remessa_id', '=', item.remessa_id)
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    // Painel e coletores acompanham a separação em tempo real.
    r.io.to(`remessa:${atualizado.remessa_id}`).emit('separacao:item-conferido', {
      remessa_id: atualizado.remessa_id,
      item_id: id,
      ok: b.ok,
      qtd_coletada: Number(atualizado.qtd_coletada),
      status_item: atualizado.status_item,
    });
    r.io.to(`empresa:${c.empresaId}`).emit('separacao:progresso', {
      remessa_id: atualizado.remessa_id,
      item_id: id,
      status_item: atualizado.status_item,
    });
    return { item: atualizado };
  });

  app.post('/api/separacao/item/:id/voltar', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = voltarItemSchema.parse(req.body);
    const atualizado = await r.db.transaction().execute(async (trx) => {
      const item = await bloquearItem(trx, c.empresaId, id);
      if (b.qtd_coletada !== undefined && b.qtd_coletada > Number(item.qtd_coletada)) {
        throw new ApiError(409, 'quantidade_excedida', 'Desfazer a conferência não pode aumentar a quantidade coletada.');
      }
      return trx.updateTable('remessa_itens')
        .set({ qtd_coletada: b.qtd_coletada, status_item: 'pendente', atualizado_em: new Date() })
        .where('id', '=', id)
        .where('remessa_id', '=', item.remessa_id)
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    return { item: atualizado };
  });

  app.post('/api/separacao/remessa/:id/conferir-final', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = conferirFinalSchema.parse(req.body);
    const remessa = await r.db.transaction().execute(async (trx) => {
      const atual = await remessaDaEmpresa(trx, c.empresaId)
        .selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!atual) throw notFound();
      if (atual.status_wms === 'conferido' && atual.nf_numero && atual.nf_numero === b.nf_numero) {
        await exigirItensConferidos(trx, id);
        return atual;
      }
      // Permite registrar a NF de remessas antigas que foram liberadas sem o número.
      if (!separacaoAberta(atual.status_wms) && !(atual.status_wms === 'conferido' && !atual.nf_numero)) {
        throw new ApiError(409, 'separacao_fechada', 'A remessa não está aberta para conferência.');
      }
      await exigirItensConferidos(trx, id);
      if (!b.nf_numero) throw new ApiError(409, 'nf_ausente', 'Registre o número da NF do Mercado Livre para liberar a remessa.');
      return trx.updateTable('remessas_full')
        .set({
          status_wms: 'conferido',
          nf_numero: b.nf_numero,
          nf_data: b.nf_data ? new Date(b.nf_data) : atual.nf_data,
          observacao: b.observacao ?? atual.observacao,
          atualizado_em: new Date(),
        })
        .where('id', '=', id)
        .where('empresa_id', '=', c.empresaId)
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    r.io.to(`empresa:${c.empresaId}`).emit('remessa:atualizada', {
      remessa_id: id,
      status_wms: 'conferido',
    });
    return { remessa };
  });

  app.post('/api/separacao/remessa/:id/concluir', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const atualizado = await r.db.transaction().execute(async (trx) => {
      const remessa = await remessaDaEmpresa(trx, c.empresaId)
        .selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!remessa) throw notFound();
      if (remessa.status_wms !== 'conferido') {
        throw new ApiError(409, 'nao_conferido', 'A remessa precisa ser conferida antes de concluir.');
      }
      if (!remessa.nf_numero) {
        throw new ApiError(409, 'nf_ausente', 'Registre o número da NF do Mercado Livre antes de concluir a remessa.');
      }
      await exigirItensConferidos(trx, id);
      return trx.updateTable('remessas_full')
        .set({ status_wms: 'concluido', atualizado_em: new Date() })
        .where('id', '=', id)
        .where('empresa_id', '=', c.empresaId)
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    r.io.to(`empresa:${c.empresaId}`).emit('remessa:atualizada', {
      remessa_id: id,
      status_wms: 'concluido',
    });
    return { remessa: atualizado };
  });
}
