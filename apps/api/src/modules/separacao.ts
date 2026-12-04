import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEmpresa, requireAdmin, ApiError, notFound } from '../authz/context.js';
import type { Resources } from './resources.js';

const conferirItemSchema = z.object({
  ok: z.boolean(),
  qtd_coletada: z.coerce.number().nonnegative().optional(),
  observacao: z.string().trim().max(500).optional(),
  operacaoId: z.uuid().optional(),
  codigo: z.string().trim().min(1).max(120).optional(),
  etapa: z.enum(['separar', 'conferir']).optional(),
  manual: z.boolean().optional(),
  componentes: z.record(z.uuid(), z.number().int().nonnegative()).optional(),
});

const voltarItemSchema = z.object({
  qtd_coletada: z.coerce.number().nonnegative().optional(),
  qtd_conferida_zpl: z.coerce.number().nonnegative().optional(),
  atualizado_em: z.iso.datetime().optional(),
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
    .select(['qtd_coletada', 'qtd_confirmada', 'qtd_conferida_zpl', 'status_item'])
    .where('remessa_id', '=', remessaId)
    .forUpdate()
    .execute();
  if (!itens.length) throw new ApiError(409, 'remessa_sem_itens', 'A remessa não tem itens para conferir.');
  const pendentes = itens.filter(
    (item) => Number(item.qtd_coletada) !== Number(item.qtd_confirmada) || item.status_item !== 'conferido' ||
      item.qtd_conferida_zpl !== null && Number(item.qtd_conferida_zpl) !== Number(item.qtd_confirmada),
  );
  if (pendentes.length) {
    throw new ApiError(409, 'conferencia_incompleta', `Existem ${pendentes.length} item(ns) não conferido(s).`);
  }
}

const remessaCampos = ['id', 'status_wms', 'nf_numero', 'nf_data', 'observacao', 'qtd_itens_confirmados'] as const;

async function atualizarProgresso(db: Resources['db'], remessaId: string) {
  const { total } = await db.selectFrom('remessa_itens').select(eb => eb.fn.countAll().as('total'))
    .where('remessa_id', '=', remessaId).where('status_item', '=', 'conferido').executeTakeFirstOrThrow();
  await db.updateTable('remessas_full').set({ qtd_itens_confirmados: Number(total), atualizado_em: new Date() })
    .where('id', '=', remessaId).execute();
}

async function validarEtiqueta(db: Resources['db'], empresaId: string, item: Awaited<ReturnType<typeof bloquearItem>>, b: z.infer<typeof conferirItemSchema>) {
  if (!b.operacaoId) throw new ApiError(422, 'id_leitura_ausente', 'Atualize o coletor antes de registrar esta leitura.');
  const produto = item.produto_id ? await db.selectFrom('produtos').select(['gtin', 'formato', 'modo_separacao'])
    .where('id', '=', item.produto_id).where('empresa_id', '=', empresaId).executeTakeFirst() : undefined;
  const codigos = [item.codigo_etiqueta_ml, item.sku, item.ean, produto?.gtin];
  if (b.codigo ? !codigos.some(codigo => codigo?.trim().toUpperCase() === b.codigo?.toUpperCase()) : !b.manual) {
    throw new ApiError(422, 'etiqueta_incorreta', 'O código lido não identifica este produto da remessa.');
  }
  if (item.produto_id && produto && (produto.formato === 'E' || produto.modo_separacao === 'kit')) {
    const partes = await db.selectFrom('produto_composicoes as c').innerJoin('produtos as p', 'p.id', 'c.componente_id')
      .select(['c.componente_id', 'c.quantidade']).where('c.produto_pai_id', '=', item.produto_id)
      .where('p.empresa_id', '=', empresaId).where('p.situacao', '=', 'A').execute();
    if (!partes.length || partes.length !== Object.keys(b.componentes ?? {}).length ||
      partes.some(parte => b.componentes?.[parte.componente_id] !== Number(parte.quantidade))) {
      throw new ApiError(422, 'kit_incompleto', 'Confira todos os componentes deste kit antes de continuar.');
    }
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

    const kits = produtos.filter((p) => p.formato === 'E' || p.modo_separacao === 'kit');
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
    const catalogoIds = [...new Set([...produtos, ...filhos].map(p => p.id))];
    const posicoes = catalogoIds.length ? await r.db.selectFrom('produto_localizacoes as p')
      .leftJoin('estoque_bins as b', join => join.onRef('b.id', '=', 'p.bin_id').onRef('b.empresa_id', '=', 'p.empresa_id'))
      .leftJoin('estoque_locais as l', join => join.onRef('l.id', '=', 'b.local_id').onRef('l.empresa_id', '=', 'b.empresa_id'))
      .select(['p.produto_id', 'p.localizacao', 'p.quantidade', 'p.quantidade_reservada', 'p.quantidade_validada', 'b.etiqueta', 'b.codigo', 'b.ordem_coleta'])
      .where('p.empresa_id', '=', c.empresaId).where('p.produto_id', 'in', catalogoIds)
      .where(eb => eb.or([eb('p.bin_id', 'is', null), eb.and([eb('b.ativo', '=', true), eb('l.ativo', '=', true)])]))
      .orderBy('b.ordem_coleta', 'asc').orderBy('p.principal', 'desc').orderBy('p.localizacao', 'asc').execute() : [];
    type Endereco = { etiqueta: string; disponivel: number | null; ordem_coleta: number | null };
    const porEndereco = new Map<string, Endereco[]>();
    for (const posicao of posicoes) {
      const lista = porEndereco.get(posicao.produto_id) ?? [];
      lista.push({ etiqueta: posicao.etiqueta ?? posicao.codigo ?? posicao.localizacao,
        disponivel: posicao.quantidade_validada ? Math.max(0, Number(posicao.quantidade) - Number(posicao.quantidade_reservada)) : null,
        ordem_coleta: posicao.ordem_coleta });
      porEndereco.set(posicao.produto_id, lista);
    }

    const enriquecidos = itens.map(item => {
        const produto = item.produto_id ? porProduto.get(item.produto_id) : undefined;
        const componentes = (item.produto_id ? componentesPorPai.get(item.produto_id) : undefined)?.map((c) => ({
          id: c.componente_id,
          sku: filhosPorId.get(c.componente_id)?.codigo ?? null,
          nome: filhosPorId.get(c.componente_id)?.nome ?? null,
          gtin: filhosPorId.get(c.componente_id)?.gtin ?? null,
          localizacoes: porEndereco.get(c.componente_id) ?? [],
          quantidade: Number(c.quantidade ?? 0),
          conferido: false,
        }));
        const localizacoes = componentes?.length ? [...new Map(componentes.flatMap(c => c.localizacoes)
          .map(endereco => [endereco.etiqueta, { ...endereco, disponivel: null }])).values()]
          .sort((a, b) => (a.ordem_coleta ?? Infinity) - (b.ordem_coleta ?? Infinity) || a.etiqueta.localeCompare(b.etiqueta, 'pt-BR'))
          : (porEndereco.get(item.produto_id ?? '') ?? []);
        return {
          ...item,
          localizacoes,
          ean: item.ean || produto?.gtin || null,
          imagem_url: produto?.imagem_url ?? null,
          formato: produto?.formato ?? null,
          modo_separacao: produto?.formato === 'E' ? 'kit' : item.codigo_etiqueta_ml && produto?.modo_separacao === 'medida'
            ? 'unidade' : (produto?.modo_separacao ?? 'unidade'),
          orientacao_medida: produto?.orientacao_medida ?? null,
          componentes,
        };
      }).sort((a, b) => (a.localizacoes[0]?.ordem_coleta ?? Infinity) - (b.localizacoes[0]?.ordem_coleta ?? Infinity)
        || (a.localizacoes[0]?.etiqueta ?? a.bin ?? '').localeCompare(b.localizacoes[0]?.etiqueta ?? b.bin ?? '', 'pt-BR', { numeric: true }));

    return { itens: enriquecidos };
  });

  app.post('/api/separacao/item/:id/conferir', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = conferirItemSchema.parse(req.body);
    const atualizado = await r.db.transaction().execute(async (trx) => {
      const item = await bloquearItem(trx, c.empresaId, id);
      if (b.operacaoId) {
        const anterior = await trx.selectFrom('full_leituras').select('entrada').where('item_id', '=', id)
          .where('operacao', '=', b.operacaoId).executeTakeFirst();
        if (anterior) {
          const gravada = conferirItemSchema.parse(anterior.entrada);
          const ordenarPartes = (partes: typeof b.componentes) => Object.entries(partes ?? {}).sort(([a], [b]) => a.localeCompare(b));
          if (gravada.ok !== b.ok || gravada.codigo !== b.codigo || gravada.etapa !== b.etapa || gravada.qtd_coletada !== b.qtd_coletada ||
            gravada.manual !== b.manual || gravada.observacao !== b.observacao || JSON.stringify(ordenarPartes(gravada.componentes)) !== JSON.stringify(ordenarPartes(b.componentes))) {
            throw new ApiError(409, 'operacao_reutilizada', 'A chave desta leitura já foi usada com outros dados.');
          }
          return item;
        }
      }
      const atual = Number(item.qtd_coletada);
      const esperada = Number(item.qtd_confirmada);
      let conferida = item.qtd_conferida_zpl;
      const reconferindo = atual > 0 && atual === esperada && item.status_item !== 'conferido';
      // Leituras unitárias incrementam um. A metragem informa o valor absoluto.
      let quantidade = b.ok ? (b.qtd_coletada ?? (reconferindo ? atual : atual + 1)) : atual;
      if (item.codigo_etiqueta_ml && b.ok) {
        await validarEtiqueta(trx, c.empresaId, item, b);
        const precisaSeparar = atual < esperada;
        if (b.etapa !== (precisaSeparar ? 'separar' : 'conferir')) throw new ApiError(409, 'etapa_alterada', 'A etapa mudou. Atualize o progresso antes da próxima leitura.');
        if (precisaSeparar) quantidade = atual + 1;
        else {
          quantidade = atual;
          conferida = Number(conferida ?? 0) + (item.status_item === 'erro' && Number(conferida) === esperada ? 0 : 1);
          if (conferida > esperada) throw new ApiError(409, 'quantidade_excedida', 'Todas as unidades já foram conferidas.');
        }
      }
      if (b.ok && quantidade > esperada) {
        throw new ApiError(409, 'quantidade_excedida', 'A quantidade coletada excede a da lista.');
      }
      const completa = quantidade === esperada && (conferida == null || Number(conferida) === esperada);
      const status = !b.ok ? 'erro' : completa ? 'conferido' : 'coletado';
      if (b.operacaoId) {
        await trx.insertInto('full_leituras').values({ item_id: id, operacao: b.operacaoId, entrada: b }).execute();
      }
      if (b.observacao || b.manual) {
        await trx.insertInto('auditoria').values({
          empresa_id: c.empresaId,
          usuario_id: c.userId,
          acao: 'separacao.item.observacao',
          entidade_tipo: 'remessa_item',
          entidade_id: id,
          metadados: { remessa_id: item.remessa_id, observacao: b.observacao, qtd_coletada: quantidade, status_item: status, manual: b.manual, etapa: b.etapa },
        }).execute();
      }
      const alterado = await trx.updateTable('remessa_itens')
        .set({ qtd_coletada: quantidade, ...(conferida != null ? { qtd_conferida_zpl: conferida } : {}), status_item: status, atualizado_em: new Date() })
        .where('id', '=', id)
        .where('remessa_id', '=', item.remessa_id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await atualizarProgresso(trx, item.remessa_id);
      return alterado;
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
      if (item.codigo_etiqueta_ml && (!b.atualizado_em || item.atualizado_em.toISOString() !== b.atualizado_em || b.qtd_conferida_zpl === undefined ||
        b.qtd_coletada === undefined || b.qtd_conferida_zpl > Number(item.qtd_conferida_zpl) || b.qtd_conferida_zpl > b.qtd_coletada ||
        Number(item.qtd_conferida_zpl) - b.qtd_conferida_zpl + Number(item.qtd_coletada) - b.qtd_coletada !== 1)) {
        throw new ApiError(409, 'item_modificado', 'O progresso mudou. Atualize o item antes de desfazer a leitura.');
      }
      const alterado = await trx.updateTable('remessa_itens')
        .set({ qtd_coletada: b.qtd_coletada, qtd_conferida_zpl: b.qtd_conferida_zpl, status_item: 'pendente', atualizado_em: new Date() })
        .where('id', '=', id)
        .where('remessa_id', '=', item.remessa_id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await atualizarProgresso(trx, item.remessa_id);
      return alterado;
    });
    return { item: atualizado };
  });

  app.post('/api/separacao/remessa/:id/conferir-final', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = conferirFinalSchema.parse(req.body);
    const remessa = await r.db.transaction().execute(async (trx) => {
      const atual = await remessaDaEmpresa(trx, c.empresaId)
        .select(remessaCampos).where('id', '=', id).forUpdate().executeTakeFirst();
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
        .returning(remessaCampos)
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
        .select(remessaCampos).where('id', '=', id).forUpdate().executeTakeFirst();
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
        .returning(remessaCampos)
        .executeTakeFirstOrThrow();
    });
    r.io.to(`empresa:${c.empresaId}`).emit('remessa:atualizada', {
      remessa_id: id,
      status_wms: 'concluido',
    });
    return { remessa: atualizado };
  });
}
