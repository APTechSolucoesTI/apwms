import { sql } from '@wms/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireEmpresa, requireAdmin, ApiError, forbidden, notFound, type RequestContext } from '../authz/context.js';
import type { Resources } from './resources.js';

const codigoLeitura = z.string().trim().min(1).max(240);
const cadenciaColetor = { config: { rateLimit: { max: 900, timeWindow: '1 minute' } } };
const conferirItemSchema = z.object({
  ok: z.boolean(),
  qtd_coletada: z.coerce.number().nonnegative().optional(),
  observacao: z.string().trim().max(500).optional(),
  operacaoId: z.uuid().optional(),
  codigo: codigoLeitura.optional(),
  localizacao: codigoLeitura.optional(),
  etapa: z.enum(['separar', 'conferir']).optional(),
  atualizadoEm: z.iso.datetime().optional(),
  manual: z.boolean().optional(),
  leiturasComponentes: z.array(z.object({ codigo: codigoLeitura, localizacao: codigoLeitura.optional() })).max(1000).optional(),
  operadorId: z.uuid().optional(),
});

const voltarItemSchema = z.object({
  operacaoId: z.uuid().optional(),
});

const efeitoLeituraSchema = z.object({
  versao: z.iso.datetime(),
  coletadaAntes: z.number().nonnegative(),
  conferidaAntes: z.number().nonnegative().nullable(),
  statusAntes: z.string(),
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

function exigirColetor(ctx: RequestContext | null) {
  const c = requireEmpresa(ctx);
  if (c.papel !== 'admin' && c.papel !== 'operador' && c.papel !== 'expedicao') throw forbidden();
  return c;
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

function normalizarCodigo(codigo: string | null | undefined) {
  return codigo?.trim().toLowerCase() ?? '';
}

function codigoIgual(lido: string, esperado: string | null | undefined) {
  return normalizarCodigo(lido) === normalizarCodigo(esperado);
}

const dadosCatalogo = ['id', 'codigo', 'imagem_url', 'formato', 'nome', 'gtin', 'modo_separacao', 'orientacao_medida', 'situacao', 'excluido_bling_em'] as const;
const skuNormalizado = sql<string>`lower(btrim(codigo))`;
const gtinNormalizado = sql<string>`lower(btrim(gtin))`;

function catalogoAtivo(db: Resources['db'], empresaId: string) {
  return db.selectFrom('produtos').where('empresa_id', '=', empresaId).where('situacao', '=', 'A').where('excluido_bling_em', 'is', null);
}

async function localizarCodigos(db: Resources['db'], empresaId: string, codigos: string[]) {
  const unicos = [...new Set(codigos.map(normalizarCodigo).filter(Boolean))];
  const candidatos = unicos.length ? await catalogoAtivo(db, empresaId).select(['id', 'codigo', 'gtin'])
    .where(eb => eb.or([eb(skuNormalizado, 'in', unicos), eb(gtinNormalizado, 'in', unicos)])).execute() : [];
  const encontrados = new Map<string, Set<string>>();
  for (const { id, codigo, gtin } of candidatos) {
    for (const valor of new Set([normalizarCodigo(codigo), normalizarCodigo(gtin)])) {
      if (!valor) continue;
      const produtos = encontrados.get(valor) ?? new Set<string>();
      produtos.add(id);
      encontrados.set(valor, produtos);
    }
  }
  return encontrados;
}

function exigirCodigoCatalogo(catalogo: Awaited<ReturnType<typeof localizarCodigos>>, lido: string, produtoId: string) {
  const candidatos = catalogo.get(normalizarCodigo(lido));
  if (candidatos && candidatos.size > 1) throw new ApiError(422, 'produto_ambiguo', 'Este código identifica mais de um produto. Leia a etiqueta interna do WMS.');
  if (!candidatos?.has(produtoId)) throw new ApiError(422, 'etiqueta_incorreta', 'O código lido não identifica este produto da remessa.');
}

async function enderecosColeta(db: Resources['db'], empresaId: string, produtos: string[]) {
  if (!produtos.length) return [];
  return db.selectFrom('produto_localizacoes as p')
    .leftJoin('estoque_bins as b', join => join.onRef('b.id', '=', 'p.bin_id').onRef('b.empresa_id', '=', 'p.empresa_id'))
    .leftJoin('estoque_locais as l', join => join.onRef('l.id', '=', 'b.local_id').onRef('l.empresa_id', '=', 'b.empresa_id'))
    .select(['p.produto_id', 'p.localizacao', 'p.quantidade', 'p.quantidade_reservada', 'p.quantidade_validada', 'b.etiqueta', 'b.codigo', 'b.ordem_coleta'])
    .where('p.empresa_id', '=', empresaId).where('p.produto_id', 'in', produtos)
    .where(eb => eb.or([eb('p.bin_id', 'is', null), eb.and([eb('b.ativo', '=', true), eb('l.ativo', '=', true)])]))
    .orderBy('b.ordem_coleta', 'asc').orderBy('p.principal', 'desc').orderBy('p.localizacao', 'asc').execute();
}

async function validarEtiqueta(db: Resources['db'], empresaId: string, item: Awaited<ReturnType<typeof bloquearItem>>, b: z.infer<typeof conferirItemSchema> & { codigo: string }) {
  const produto = item.produto_id ? await db.selectFrom('produtos').select(dadosCatalogo)
    .where('id', '=', item.produto_id).where('empresa_id', '=', empresaId).executeTakeFirst()
    : await resolverProdutoLegado(db, empresaId, item.sku);
  if (!produto) throw new ApiError(422, 'produto_sem_cadastro', 'O item precisa de um SKU que identifique um único produto ativo no catálogo da empresa.');
  if (produto.situacao !== 'A' || produto.excluido_bling_em) {
    throw new ApiError(422, 'produto_inativo', 'Este produto está inativo. Revise o cadastro para continuar.');
  }
  const oficial = [item.codigo_etiqueta_ml, item.inventory_id].some(codigo => codigoIgual(b.codigo, codigo));
  if (oficial) {
    const repetido = await db.selectFrom('remessa_itens').select('id').where('remessa_id', '=', item.remessa_id)
      .where('id', '<>', item.id).where(eb => eb.or([
        eb(sql<string>`lower(btrim(codigo_etiqueta_ml))`, '=', normalizarCodigo(b.codigo)),
        eb(sql<string>`lower(btrim(inventory_id))`, '=', normalizarCodigo(b.codigo)),
      ])).where(eb => eb.or([
        eb('produto_id', 'is distinct from', item.produto_id),
        eb(sql<string>`lower(btrim(sku))`, 'is distinct from', normalizarCodigo(item.sku)),
      ])).executeTakeFirst();
    if (repetido) throw new ApiError(422, 'produto_ambiguo', 'A etiqueta identifica mais de um produto nesta remessa. Leia a etiqueta interna do WMS.');
  } else if (!codigoIgual(b.codigo, `WMS-P:${produto.id}`)) {
    exigirCodigoCatalogo(await localizarCodigos(db, empresaId, [b.codigo]), b.codigo, produto.id);
  }
  const separar = b.etapa === 'separar';
  if (produto && (produto.formato === 'E' || produto.modo_separacao === 'kit')) {
    const partes = await db.selectFrom('produto_composicoes as c').leftJoin('produtos as p', (join) => join
      .onRef('p.id', '=', 'c.componente_id').on('p.empresa_id', '=', empresaId))
      .select(['c.componente_id', 'c.quantidade', 'p.codigo', 'p.gtin', 'p.situacao', 'p.excluido_bling_em', 'p.formato', 'p.modo_separacao'])
      .where('c.produto_pai_id', '=', produto.id).execute();
    if (!partes.length || partes.some(parte => parte.situacao !== 'A' || parte.excluido_bling_em || parte.formato === 'E'
      || parte.modo_separacao === 'kit' || !Number.isSafeInteger(Number(parte.quantidade)) || Number(parte.quantidade) < 1)) {
      throw new ApiError(422, 'composicao_invalida', 'Revise os componentes inativos ou inválidos deste kit.');
    }
    const leituras = b.leiturasComponentes ?? [];
    if (leituras.length !== partes.reduce((total, parte) => total + Number(parte.quantidade), 0)) {
      throw new ApiError(422, 'kit_incompleto', 'Leia cada unidade dos componentes deste kit para continuar.');
    }
    const enderecos = separar ? await enderecosColeta(db, empresaId, partes.map(parte => parte.componente_id)) : [];
    const aliases = await localizarCodigos(db, empresaId, leituras.filter(({ codigo }) => !normalizarCodigo(codigo).startsWith('wms-p:')).map(({ codigo }) => codigo));
    const lidos = new Map<string, number>();
    for (const leitura of leituras) {
      const candidatos = partes.filter(parte => [parte.codigo, parte.gtin, `WMS-P:${parte.componente_id}`]
        .some(codigo => codigoIgual(leitura.codigo, codigo)));
      const componente = candidatos.length === 1 ? candidatos[0] : undefined;
      if (!componente) throw new ApiError(422, 'componente_incorreto', 'O código lido não identifica um único componente deste kit.');
      if (!codigoIgual(leitura.codigo, `WMS-P:${componente.componente_id}`)) exigirCodigoCatalogo(aliases, leitura.codigo, componente.componente_id);
      if (separar) exigirLocalizacao(enderecos, componente.componente_id, leitura.localizacao, leitura.codigo);
      lidos.set(componente.componente_id, (lidos.get(componente.componente_id) ?? 0) + 1);
    }
    if (partes.some(parte => lidos.get(parte.componente_id) !== Number(parte.quantidade))) {
      throw new ApiError(422, 'kit_incompleto', 'A quantidade lida deve corresponder à de cada componente do kit.');
    }
    return produto;
  }
  if (separar) {
    exigirLocalizacao(await enderecosColeta(db, empresaId, [produto.id]), produto.id, b.localizacao, b.codigo);
  }
  return produto;
}

async function resolverProdutoLegado(db: Resources['db'], empresaId: string, sku: string | null) {
  if (!normalizarCodigo(sku)) return undefined;
  const encontrados = await catalogoAtivo(db, empresaId).select(dadosCatalogo).where(skuNormalizado, '=', normalizarCodigo(sku)).limit(2).execute();
  return encontrados.length === 1 ? encontrados[0] : undefined;
}

function exigirLocalizacao(posicoes: Awaited<ReturnType<typeof enderecosColeta>>, produtoId: string, lida: string | undefined, codigoProduto: string) {
  const enderecos = posicoes.filter(posicao => posicao.produto_id === produtoId);
  if (!enderecos.length) throw new ApiError(422, 'sem_localizacao', 'O produto está sem uma localização ativa para coleta.');
  const localizacaoValida = lida && !codigoIgual(lida, codigoProduto) && enderecos.some(posicao => (posicao.codigo || posicao.etiqueta
    ? [posicao.codigo, posicao.etiqueta] : [posicao.localizacao]).some(codigo => codigoIgual(lida, codigo)));
  if (!localizacaoValida) throw new ApiError(422, 'localizacao_incorreta', 'Leia a etiqueta de uma localização indicada para este produto.');
}

export function registerSeparacao(app: FastifyInstance, r: Resources) {
  app.get('/api/separacao/remessa/:id/itens', cadenciaColetor, async (req) => {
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
          .select(dadosCatalogo)
          .where('id', 'in', produtoIds)
          .where('empresa_id', '=', c.empresaId)
          .execute()
      : [];
    const porProduto = new Map(produtos.map((p) => [p.id, p]));

    const skusLegados = [...new Set(itens.filter(item => !item.produto_id).map(item => normalizarCodigo(item.sku)).filter(Boolean))];
    const candidatosLegados = skusLegados.length ? await catalogoAtivo(r.db, c.empresaId).select(dadosCatalogo)
      .where(skuNormalizado, 'in', skusLegados).execute() : [];
    const porSku = new Map<string, (typeof candidatosLegados)[number] | null>();
    for (const candidato of candidatosLegados) {
      const sku = normalizarCodigo(candidato.codigo);
      porSku.set(sku, porSku.has(sku) ? null : candidato);
    }
    const produtoDoItem = (item: (typeof itens)[number]) => item.produto_id ? porProduto.get(item.produto_id) : porSku.get(normalizarCodigo(item.sku));
    const produtosDosItens = [...new Map([...produtos, ...candidatosLegados].map(produto => [produto.id, produto])).values()];

    const kits = produtosDosItens.filter((p) => p.formato === 'E' || p.modo_separacao === 'kit');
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
    const catalogoIds = [...new Set([...produtosDosItens, ...filhos].map(p => p.id))];
    const posicoes = await enderecosColeta(r.db, c.empresaId, catalogoIds);
    type Endereco = { etiqueta: string; codigo: string | null; disponivel: number | null; ordem_coleta: number | null };
    const porEndereco = new Map<string, Endereco[]>();
    for (const posicao of posicoes) {
      const lista = porEndereco.get(posicao.produto_id) ?? [];
      lista.push({ etiqueta: posicao.etiqueta ?? posicao.codigo ?? posicao.localizacao, codigo: posicao.codigo,
        disponivel: posicao.quantidade_validada ? Math.max(0, Number(posicao.quantidade) - Number(posicao.quantidade_reservada)) : null,
        ordem_coleta: posicao.ordem_coleta });
      porEndereco.set(posicao.produto_id, lista);
    }

    const enriquecidos = itens.map(item => {
        const produto = produtoDoItem(item);
        const componentes = (produto ? componentesPorPai.get(produto.id) : undefined)?.map((c) => ({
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
          : (porEndereco.get(produto?.id ?? '') ?? []);
        return {
          ...item,
          localizacoes,
          produto_id: produto?.id ?? null,
          codigo_catalogo: produto?.codigo ?? null,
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

  app.post('/api/separacao/item/:id/conferir', cadenciaColetor, async (req) => {
    const c = exigirColetor(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = { ...conferirItemSchema.parse(req.body), operadorId: c.userId };
    const resultado = await r.db.transaction().execute(async (trx) => {
      const item = await bloquearItem(trx, c.empresaId, id);
      if (b.operacaoId) {
        const anterior = await trx.selectFrom('full_leituras').select('entrada').where('item_id', '=', id)
          .where('operacao', '=', b.operacaoId).executeTakeFirst();
        if (anterior) {
          const gravada = conferirItemSchema.parse(anterior.entrada);
          if (JSON.stringify(gravada) !== JSON.stringify(b)) {
            throw new ApiError(409, 'operacao_reutilizada', 'A chave desta leitura já foi usada com outros dados.');
          }
          return { item, alterado: false };
        }
      }
      const atual = Number(item.qtd_coletada);
      const esperada = Number(item.qtd_confirmada);
      let conferida = item.qtd_conferida_zpl;
      const etapaAtual = atual < esperada ? 'separar' : 'conferir';
      let produto: Awaited<ReturnType<typeof validarEtiqueta>> | undefined;
      if (b.ok) {
        if (!b.operacaoId || !b.atualizadoEm || !b.codigo || b.manual) {
          throw new ApiError(422, 'leitura_obrigatoria', 'Leia os códigos obrigatórios no coletor para registrar o item.');
        }
        if (b.atualizadoEm !== item.atualizado_em.toISOString()) throw new ApiError(409, 'item_modificado', 'O item mudou. Atualize e leia os códigos novamente.');
        if (b.etapa !== etapaAtual) throw new ApiError(409, 'etapa_alterada', 'A etapa mudou. Atualize o progresso antes da próxima leitura.');
        if (item.status_item === 'conferido') throw new ApiError(409, 'item_conferido', 'Este item já foi conferido.');
        produto = await validarEtiqueta(trx, c.empresaId, item, { ...b, codigo: b.codigo });
      }
      const reconferindo = atual > 0 && atual === esperada && item.status_item !== 'conferido';
      const leituraMedida = !item.codigo_etiqueta_ml && produto?.formato !== 'E' && produto?.modo_separacao === 'medida';
      if (b.ok && leituraMedida && (b.qtd_coletada === undefined || b.qtd_coletada < atual || (b.qtd_coletada === atual && etapaAtual === 'separar'))) {
        throw new ApiError(422, 'metragem_invalida', 'Informe o total coletado após a leitura do produto.');
      }
      // Uma leitura confirma uma unidade. Apenas itens de metragem informam o valor total.
      let quantidade = b.ok ? (leituraMedida ? b.qtd_coletada! : (reconferindo || esperada === 0 ? atual : atual + 1)) : atual;
      if (item.codigo_etiqueta_ml && b.ok) {
        if (etapaAtual === 'separar') quantidade = atual + 1;
        else {
          quantidade = atual;
          conferida = Number(conferida ?? 0) + (Number(conferida) === esperada ? 0 : 1);
          if (conferida > esperada) throw new ApiError(409, 'quantidade_excedida', 'Todas as unidades já foram conferidas.');
        }
      }
      if (b.ok && quantidade > esperada) {
        throw new ApiError(409, 'quantidade_excedida', 'A quantidade coletada excede a da lista.');
      }
      const completa = quantidade === esperada && (conferida == null || Number(conferida) === esperada);
      const status = !b.ok ? 'erro' : completa ? 'conferido' : 'coletado';
      const atualizadoEm = new Date(Math.max(Date.now(), item.atualizado_em.getTime() + 1));
      if (b.operacaoId) await trx.insertInto('full_leituras').values({ item_id: id, operacao: b.operacaoId, entrada: {
        ...b, efeito: b.ok ? { versao: atualizadoEm.toISOString(), coletadaAntes: atual,
          conferidaAntes: item.qtd_conferida_zpl === null ? null : Number(item.qtd_conferida_zpl), statusAntes: item.status_item } : undefined,
      } }).execute();
      await trx.insertInto('auditoria').values({
        empresa_id: c.empresaId,
        usuario_id: c.userId,
        acao: b.observacao ? 'separacao.item.observacao' : b.ok ? 'separacao.item.leitura' : 'separacao.item.divergencia',
        entidade_tipo: 'remessa_item',
        entidade_id: id,
        metadados: { remessa_id: item.remessa_id, operacao_id: b.operacaoId, observacao: b.observacao,
          qtd_coletada: quantidade, qtd_conferida: conferida, status_item: status, etapa: b.etapa },
      }).execute();
      const alterado = await trx.updateTable('remessa_itens')
        .set({ qtd_coletada: quantidade, ...(conferida != null ? { qtd_conferida_zpl: conferida } : {}), status_item: status,
          atualizado_em: atualizadoEm, ...(!item.produto_id && produto ? { produto_id: produto.id } : {}) })
        .where('id', '=', id)
        .where('remessa_id', '=', item.remessa_id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await atualizarProgresso(trx, item.remessa_id);
      return { item: alterado, alterado: true };
    });
    const { item: atualizado } = resultado;
    if (!resultado.alterado) return { item: atualizado };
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

  app.post('/api/separacao/item/:id/voltar', cadenciaColetor, async (req) => {
    const c = exigirColetor(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = voltarItemSchema.parse(req.body);
    const atualizado = await r.db.transaction().execute(async (trx) => {
      const item = await bloquearItem(trx, c.empresaId, id);
      const leitura = b.operacaoId ? await trx.selectFrom('full_leituras').select('entrada').where('item_id', '=', id)
        .where('operacao', '=', b.operacaoId).executeTakeFirst() : undefined;
      const prova = conferirItemSchema.safeParse(leitura?.entrada);
      const efeito = z.object({ efeito: efeitoLeituraSchema }).safeParse(leitura?.entrada);
      if (!prova.data?.ok || prova.data.operadorId !== c.userId || efeito.data?.efeito.versao !== item.atualizado_em.toISOString()) {
        throw new ApiError(409, 'item_modificado', 'O progresso mudou. Atualize o item antes de desfazer a leitura.');
      }
      const { coletadaAntes, conferidaAntes, statusAntes } = efeito.data.efeito;
      const alterado = await trx.updateTable('remessa_itens')
        .set({ qtd_coletada: coletadaAntes, qtd_conferida_zpl: conferidaAntes, status_item: statusAntes,
          atualizado_em: new Date(Math.max(Date.now(), item.atualizado_em.getTime() + 1)) })
        .where('id', '=', id)
        .where('remessa_id', '=', item.remessa_id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await atualizarProgresso(trx, item.remessa_id);
      await trx.insertInto('auditoria').values({ empresa_id: c.empresaId, usuario_id: c.userId, acao: 'separacao.item.leitura_desfeita',
        entidade_tipo: 'remessa_item', entidade_id: id, metadados: { remessa_id: item.remessa_id, operacao_id: b.operacaoId,
          qtd_coletada: coletadaAntes, qtd_conferida: conferidaAntes } }).execute();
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
