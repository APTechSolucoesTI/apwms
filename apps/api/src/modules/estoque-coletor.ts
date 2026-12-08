import { sql, type DB, type Kysely } from '@wms/db';
import type { FastifyInstance } from 'fastify';
import type { Selectable } from 'kysely';
import { z } from 'zod';
import { ApiError, forbidden, notFound, requireEmpresa, type RequestContext } from '../authz/context.js';

type Banco = Kysely<DB>;
type Operacao = Selectable<DB['estoque_operacoes_coletor']>;
type Leitura = Selectable<DB['estoque_leituras_coletor']>;
const tipoSchema = z.enum(['recebimento', 'armazenagem', 'movimentacao', 'inventario']);
const selecao = z.strictObject({
  id: z.uuid(), tipo: tipoSchema, produtoId: z.uuid(), origemId: z.uuid().optional(), destinoId: z.uuid(),
  documento: z.string().trim().min(1).max(120).optional(),
});
const parametro = z.object({ id: z.uuid() });
const leituraSchema = z.strictObject({ etapa: z.number().int().min(0).max(2), codigo: z.string().trim().min(1).max(200) });
const quantidadeSchema = z.strictObject({ quantidade: z.number().nonnegative().max(99_999_999_999.999).multipleOf(0.001) });
const referencia = z.object({ id: z.uuid(), codigo: z.string(), nome: z.string() });
const contextoSchema = z.object({
  produto: referencia.extend({ modoSeparacao: z.string() }), origem: referencia.nullable(), destino: referencia,
});
const rota = '/api/estoque/operacoes-coletor';
const limites = { config: { rateLimit: { max: 900, timeWindow: '1 minute' } } };
const normalizar = (codigo: string) => codigo.trim().toLowerCase();

function exigirOperador(contexto: RequestContext | null) {
  const c = requireEmpresa(contexto);
  if (c.papel !== 'admin' && c.papel !== 'operador') throw forbidden();
  return c;
}

function emAndamento(operacao: Operacao) {
  if (operacao.status !== 'aberta') throw new ApiError(409, 'operacao_encerrada', 'Esta operação já foi encerrada.');
}

function etapas(contexto: z.infer<typeof contextoSchema>, tipo: Operacao['tipo']) {
  const produto = { tipo: 'produto' as const, titulo: 'Leia a etiqueta do produto', referencia: contexto.produto.codigo };
  const destino = { tipo: 'destino' as const, titulo: tipo === 'inventario' ? 'Leia a localização da contagem' : 'Leia a localização de destino', referencia: contexto.destino.codigo };
  return contexto.origem ? [
    { tipo: 'origem' as const, titulo: 'Leia a localização de origem', referencia: contexto.origem.codigo }, produto, destino,
  ] : [destino, produto];
}

function apresentar(o: Operacao, leituras: Leitura[]) {
  const dados = contextoSchema.parse(o.contexto);
  return {
    id: o.id, tipo: o.tipo, status: o.status, ...dados, etapas: etapas(dados, o.tipo),
    leituras: leituras.map(l => ({ etapa: l.etapa, codigo: l.codigo, em: l.criado_em })),
    quantidade: o.quantidade == null ? null : Number(o.quantidade), documento: o.documento,
    criadoEm: o.criado_em, concluidoEm: o.concluido_em,
  };
}

function operacoes(db: Banco, c: ReturnType<typeof exigirOperador>) {
  return db.selectFrom('estoque_operacoes_coletor').selectAll().where('empresa_id', '=', c.empresaId).where('usuario_id', '=', c.userId);
}

async function obterOperacao(db: Banco, c: ReturnType<typeof exigirOperador>, id: string, bloquear = false) {
  const consulta = operacoes(db, c).where('id', '=', id);
  const operacao = await (bloquear ? consulta.forUpdate() : consulta).executeTakeFirst();
  if (!operacao) throw notFound();
  const leituras = await db.selectFrom('estoque_leituras_coletor').selectAll().where('operacao_id', '=', id).orderBy('etapa').execute();
  return { operacao, leituras };
}

function produtosAtivos(db: Banco, empresa: string) {
  return db.selectFrom('produtos').where('empresa_id', '=', empresa).where('situacao', '=', 'A').where('excluido_bling_em', 'is', null);
}

async function dadosAtuais(db: Banco, empresa: string, produtoId: string, origemId: string | null, destinoId: string) {
  // A edição de posições, as operações e a carga de catálogo serializam pelo mesmo produto.
  const produto = await produtosAtivos(db, empresa).select(['id', 'codigo', 'nome', 'modo_separacao', 'integracao_id'])
    .where('id', '=', produtoId).forUpdate().executeTakeFirst();
  if (!produto) throw new ApiError(404, 'produto_inativo', 'O produto precisa estar ativo no catálogo desta empresa.');
  const ids = origemId ? [origemId, destinoId] : [destinoId];
  const locais = await db.selectFrom('estoque_bins as b').innerJoin('estoque_locais as l', j => j
    .onRef('b.local_id', '=', 'l.id').onRef('b.empresa_id', '=', 'l.empresa_id'))
    .select(['b.id', 'b.codigo', 'b.etiqueta', 'b.nome']).where('b.empresa_id', '=', empresa)
    .where('b.id', 'in', ids).where('b.ativo', '=', true).where('l.ativo', '=', true).orderBy('b.id').forShare(['b', 'l']).execute();
  const destino = locais.find(l => l.id === destinoId);
  const origem = locais.find(l => l.id === origemId) ?? null;
  if (!destino || (origemId && !origem)) throw new ApiError(404, 'localizacao_inativa', 'Selecione localizações ativas desta empresa.');
  return { produto, origem, destino };
}

async function conferirCodigo(db: Banco, empresa: string, dados: Awaited<ReturnType<typeof dadosAtuais>>, tipo: 'origem' | 'destino' | 'produto', codigo: string) {
  const lido = normalizar(codigo);
  if (tipo !== 'produto') {
    const local = dados[tipo];
    if (!local || ![local.etiqueta, local.codigo].some(x => x && normalizar(x) === lido)) {
      throw new ApiError(422, 'localizacao_incorreta', 'O código lido não corresponde à localização desta etapa.');
    }
    return;
  }
  if (lido === `wms-p:${dados.produto.id}`) return;
  const encontrados = await produtosAtivos(db, empresa).select('id').where(eb => eb.or([
    eb(sql<string>`lower(btrim(codigo))`, '=', lido), eb(sql<string>`lower(btrim(gtin))`, '=', lido),
  ])).limit(2).execute();
  if (encontrados.length > 1) throw new ApiError(422, 'produto_ambiguo', 'Este código identifica mais de um produto. Leia a etiqueta interna do WMS.');
  if (encontrados[0]?.id !== dados.produto.id) {
    throw new ApiError(422, 'produto_incorreto', 'O código lido não identifica o produto desta operação.');
  }
}

function posicao(db: Banco, o: Operacao, bin: string) {
  return db.selectFrom('produto_localizacoes').selectAll().select(sql<string>`xmin::text`.as('versao')).where('empresa_id', '=', o.empresa_id)
    .where('produto_id', '=', o.produto_id).where('bin_id', '=', bin).forUpdate().executeTakeFirst();
}

function versaoContagem(p: Awaited<ReturnType<typeof posicao>>) {
  return p ? `${p.id}:${p.versao}` : 'vazio';
}

async function aplicarEstoque(db: Banco, o: Operacao, dados: Awaited<ReturnType<typeof dadosAtuais>>, quantidade: number) {
  const origem = dados.origem ? await posicao(db, o, dados.origem.id) : undefined;
  const destino = await posicao(db, o, dados.destino.id);
  const inventario = o.tipo === 'inventario';
  if (inventario && o.versao_contagem !== versaoContagem(destino)) {
    throw new ApiError(409, 'contagem_desatualizada', 'Houve uma alteração de saldo durante a contagem. Cancele e conte novamente.');
  }
  if (dados.origem && !origem?.quantidade_validada) {
    throw new ApiError(409, 'estoque_insuficiente', 'A origem precisa ter saldo contado e disponível para esta quantidade.');
  }
  if (!inventario && destino && !destino.quantidade_validada && Number(destino.quantidade) !== 0) {
    throw new ApiError(409, 'destino_sem_contagem', 'Faça o inventário do destino antes de somar unidades ao saldo legado.');
  }
  if (!destino && await db.selectFrom('produto_localizacoes').select('id').where('empresa_id', '=', o.empresa_id)
    .where('produto_id', '=', o.produto_id).where('bin_id', 'is', null)
    .where(sql<string>`lower(btrim(localizacao))`, 'in', [normalizar(dados.destino.codigo), normalizar(dados.destino.etiqueta ?? dados.destino.codigo)])
    .executeTakeFirst()) {
    throw new ApiError(409, 'posicao_legada', 'Associe a posição existente ao endereço na tela do produto antes de usar o coletor.');
  }

  const agora = new Date();
  const campos = { atualizado_em: agora, quantidade_validada: true };
  const local = dados.destino.etiqueta ?? dados.destino.codigo;
  const saldoDestino = inventario ? quantidade : sql<number>`quantidade + ${quantidade}::numeric`;
  const nova = destino
    ? await db.updateTable('produto_localizacoes').set({ ...campos, quantidade: saldoDestino }).where('id', '=', destino.id)
      .$if(inventario, q => q.where('quantidade_reservada', '<=', quantidade)).returning(['id', 'quantidade', 'deposito_id']).executeTakeFirst()
    : await db.insertInto('produto_localizacoes').values({ ...campos, empresa_id: o.empresa_id, produto_id: o.produto_id,
      bin_id: o.destino_id, integracao_id: dados.produto.integracao_id, localizacao: dados.destino.codigo, quantidade })
      .returning(['id', 'quantidade', 'deposito_id']).executeTakeFirstOrThrow();
  if (!nova) throw new ApiError(409, 'saldo_reservado', 'A contagem está abaixo da quantidade reservada nesta posição. Revise as reservas.');

  const principal = await db.selectFrom('produto_localizacoes').select('id').where('empresa_id', '=', o.empresa_id)
    .where('produto_id', '=', o.produto_id).where('principal', '=', true).executeTakeFirst();
  if (!principal) await db.updateTable('produto_localizacoes').set({ principal: true }).where('id', '=', nova.id).execute();
  await db.updateTable('produtos').set({ localizacao_wms_assumida: true, ...(!principal && { localizacao_wms: local }) })
    .where('empresa_id', '=', o.empresa_id).where('id', '=', o.produto_id).execute();

  const comum = {
    empresa_id: o.empresa_id, produto_id: o.produto_id, usuario_id: o.usuario_id, origem: 'wms',
    integracao_id: dados.produto.integracao_id, documento: o.documento, observacao: o.tipo,
    localizacao_origem: dados.origem ? (dados.origem.etiqueta ?? dados.origem.codigo) : null, localizacao_destino: local,
  };
  if (origem) {
    const atualizada = await db.updateTable('produto_localizacoes').set({ ...campos, quantidade: sql<number>`quantidade - ${quantidade}::numeric` })
      .where('id', '=', origem.id).where(sql<number>`quantidade - quantidade_reservada`, '>=', quantidade)
      .returning(['quantidade', 'deposito_id']).executeTakeFirst();
    if (!atualizada) throw new ApiError(409, 'estoque_insuficiente', 'A origem ficou sem saldo disponível.');
    await db.insertInto('estoque_movimentos').values({ ...comum, tipo: 'transferencia', localizacao_id: origem.id,
      deposito_id: atualizada.deposito_id, saldo_resultante: atualizada.quantidade, quantidade: -quantidade, origem_id: `coletor:${o.id}:origem` }).execute();
  }
  await db.insertInto('estoque_movimentos').values({ ...comum, tipo: inventario ? 'ajuste' : origem ? 'transferencia' : 'entrada',
    localizacao_id: nova.id, deposito_id: nova.deposito_id, saldo_resultante: nova.quantidade,
    quantidade: inventario ? sql<number>`${quantidade}::numeric - ${destino?.quantidade ?? 0}::numeric` : quantidade,
    origem_id: `coletor:${o.id}:destino` }).execute();
  return agora;
}

export function registerEstoqueColetor(app: FastifyInstance, db: Banco) {
  app.get(rota, limites, async req => {
    const c = exigirOperador(req.ctx);
    const registros = await operacoes(db, c).orderBy(sql`(status = 'aberta')`, 'desc').orderBy('criado_em', 'desc').limit(30).execute();
    if (!registros.length) return { operacoes: [] };
    const leituras = await db.selectFrom('estoque_leituras_coletor').selectAll().where('operacao_id', 'in', registros.map(o => o.id)).orderBy('etapa').execute();
    return { operacoes: registros.map(o => apresentar(o, leituras.filter(l => l.operacao_id === o.id))) };
  });

  app.post(rota, limites, async (req, reply) => {
    const c = exigirOperador(req.ctx);
    const b = selecao.parse(req.body);
    const transferencia = b.tipo === 'armazenagem' || b.tipo === 'movimentacao';
    if (transferencia !== Boolean(b.origemId) || b.origemId === b.destinoId) {
      throw new ApiError(422, 'origem_destino', 'Confira as localizações exigidas para esta operação.');
    }
    const resultado = await db.transaction().execute(async trx => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`estoque-coletor:${b.id}`}, 0))`.execute(trx);
      const previa = await operacoes(trx, c).where('id', '=', b.id).executeTakeFirst();
      if (previa) {
        if (previa.tipo !== b.tipo || previa.produto_id !== b.produtoId || previa.destino_id !== b.destinoId ||
          previa.origem_id !== (b.origemId ?? null) || previa.documento !== (b.documento ?? null)) {
          throw new ApiError(409, 'operacao_reutilizada', 'Já existe uma operação com este identificador.');
        }
        const { leituras } = await obterOperacao(trx, c, b.id, true);
        return { status: 200, operacao: apresentar(previa, leituras) };
      }
      const dados = await dadosAtuais(trx, c.empresaId, b.produtoId, b.origemId ?? null, b.destinoId);
      const contexto = contextoSchema.parse({
        produto: { ...dados.produto, modoSeparacao: dados.produto.modo_separacao },
        origem: dados.origem && { ...dados.origem, codigo: dados.origem.etiqueta ?? dados.origem.codigo },
        destino: { ...dados.destino, codigo: dados.destino.etiqueta ?? dados.destino.codigo },
      });
      const criada = await trx.insertInto('estoque_operacoes_coletor').values({ id: b.id, empresa_id: c.empresaId, usuario_id: c.userId,
        tipo: b.tipo, produto_id: b.produtoId, origem_id: b.origemId, destino_id: b.destinoId, documento: b.documento, contexto })
        .onConflict(oc => oc.column('id').doNothing()).returningAll().executeTakeFirst();
      if (!criada) throw new ApiError(409, 'operacao_reutilizada', 'Já existe uma operação com este identificador.');
      return { status: 201, operacao: apresentar(criada, []) };
    });
    return reply.code(resultado.status).send({ operacao: resultado.operacao });
  });

  app.get(rota + '/:id', limites, async req => {
    const c = exigirOperador(req.ctx);
    const { id } = parametro.parse(req.params);
    const { operacao, leituras } = await obterOperacao(db, c, id);
    return { operacao: apresentar(operacao, leituras) };
  });

  app.post(rota + '/:id/leituras', limites, async req => {
    const c = exigirOperador(req.ctx);
    const { id } = parametro.parse(req.params);
    const { etapa, codigo } = leituraSchema.parse(req.body);
    return db.transaction().execute(async trx => {
      const { operacao: o, leituras } = await obterOperacao(trx, c, id, true);
      const previa = leituras.find(l => l.etapa === etapa);
      if (previa && normalizar(previa.codigo) === normalizar(codigo)) return { operacao: apresentar(o, leituras) };
      emAndamento(o);
      const plano = etapas(contextoSchema.parse(o.contexto), o.tipo);
      if (etapa !== leituras.length || !plano[etapa]) throw new ApiError(409, 'etapa_incorreta', 'Siga a ordem das leituras exibidas no coletor.');
      if (leituras.some(l => normalizar(l.codigo) === normalizar(codigo))) {
        throw new ApiError(422, 'leitura_repetida', 'Este código já validou outra etapa. Leia a etiqueta solicitada.');
      }
      const atual = await dadosAtuais(trx, o.empresa_id, o.produto_id, o.origem_id, o.destino_id);
      await conferirCodigo(trx, o.empresa_id, atual, plano[etapa].tipo, codigo);
      const registro = await trx.insertInto('estoque_leituras_coletor').values({ operacao_id: o.id, etapa, codigo }).returningAll().executeTakeFirstOrThrow();
      if (o.tipo === 'inventario' && etapa === plano.length - 1) {
        const versao = versaoContagem(await posicao(trx, o, o.destino_id));
        await trx.updateTable('estoque_operacoes_coletor').set({ versao_contagem: versao }).where('id', '=', o.id).execute();
      }
      return { operacao: apresentar(o, [...leituras, registro]) };
    });
  });

  app.post(rota + '/:id/concluir', limites, async req => {
    const c = exigirOperador(req.ctx);
    const { id } = parametro.parse(req.params);
    const { quantidade } = quantidadeSchema.parse(req.body);
    return db.transaction().execute(async trx => {
      const { operacao: o, leituras } = await obterOperacao(trx, c, id, true);
      if (o.status === 'concluida' && Number(o.quantidade) === quantidade) return { operacao: apresentar(o, leituras) };
      emAndamento(o);
      const plano = etapas(contextoSchema.parse(o.contexto), o.tipo);
      if (leituras.length !== plano.length) throw new ApiError(409, 'leituras_pendentes', 'Conclua as leituras antes de informar a quantidade.');
      const atual = await dadosAtuais(trx, o.empresa_id, o.produto_id, o.origem_id, o.destino_id);
      if ((o.tipo !== 'inventario' && quantidade === 0) || (atual.produto.modo_separacao !== 'medida' && !Number.isInteger(quantidade))) {
        throw new ApiError(422, 'quantidade_invalida', 'Informe uma quantidade válida para a unidade do produto.');
      }
      for (const l of leituras) await conferirCodigo(trx, o.empresa_id, atual, plano[l.etapa]!.tipo, l.codigo);
      const agora = await aplicarEstoque(trx, o, atual, quantidade);
      const concluida = await trx.updateTable('estoque_operacoes_coletor').set({ status: 'concluida', quantidade, concluido_em: agora })
        .where('id', '=', o.id).returningAll().executeTakeFirstOrThrow();
      await trx.insertInto('auditoria').values({ empresa_id: c.empresaId, usuario_id: c.userId, acao: `estoque.${o.tipo}.concluido`,
        entidade_id: o.id, entidade_tipo: 'estoque_operacao', request_id: c.requestId, ip: c.ip,
        metadados: { produto_id: o.produto_id, origem_id: o.origem_id, destino_id: o.destino_id, quantidade, documento: o.documento } }).execute();
      return { operacao: apresentar(concluida, leituras) };
    });
  });

  app.post(rota + '/:id/cancelar', limites, async req => {
    const c = exigirOperador(req.ctx);
    const { id } = parametro.parse(req.params);
    return db.transaction().execute(async trx => {
      const { operacao: o, leituras } = await obterOperacao(trx, c, id, true);
      if (o.status === 'cancelada') return { operacao: apresentar(o, leituras) };
      emAndamento(o);
      const cancelada = await trx.updateTable('estoque_operacoes_coletor').set({ status: 'cancelada' })
        .where('id', '=', o.id).returningAll().executeTakeFirstOrThrow();
      return { operacao: apresentar(cancelada, leituras) };
    });
  });
}
