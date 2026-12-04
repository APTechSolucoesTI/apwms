import { createHash } from 'node:crypto';
import { sql, type DB, type Kysely } from '@wms/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, requireAdmin, requireEmpresa } from '../authz/context.js';

const idSchema = z.object({ id: z.uuid() });
const ativoFiltro = z.stringbool().optional();
const localSchema = z.object({
  nome: z.string().trim().min(1).max(100),
  tipo: z.string().trim().min(1).max(50),
  parent_id: z.uuid().nullish(),
  ativo: z.boolean().optional(),
});
const binSchema = z.object({
  local_id: z.uuid(),
  codigo: z.string().trim().min(1).max(100).optional(),
  nome: z.string().trim().min(1).max(120).optional(),
  etiqueta: z.string().trim().min(1).max(200).nullish(),
  ativo: z.boolean().optional(),
  ordem_coleta: z.number().int().min(0).max(2_147_483_647).optional(),
  capacidade: z.number().min(0).max(99_999_999_999.999).nullish(),
});
const paginaSchema = z.object({
  search: z.string().trim().max(150).optional(),
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(100).default(10),
});
const queryBins = z.object({
  local_id: z.uuid().optional(),
  ativo: ativoFiltro,
  vinculo: z.enum(['com', 'sem']).optional(),
}).extend(paginaSchema.shape);

const termoBusca = (valor: string) => '%' + valor.replace(/[\\%_]/g, '\\$&') + '%';

function validarDuplicidade(error: unknown): never {
  if (error instanceof Error && 'code' in error && error.code === '23505') {
    throw new ApiError(409, 'estoque_duplicado', 'Já existe um registro com essa identificação.');
  }
  throw error;
}

async function exigirIdentificacaoLivre(db: Kysely<DB>, empresa: string, aliases: string[], ignorar?: string) {
  const normalizados = [...new Set(aliases.map(alias => alias.trim().toLowerCase()))].sort();
  for (const n of normalizados) {
    await sql`select pg_advisory_xact_lock(hashtextextended(${'endereco-estoque:' + empresa + ':' + n}, 0))`.execute(db);
  }
  let consulta = db.selectFrom('estoque_bins').select('id').where('empresa_id', '=', empresa);
  if (ignorar) consulta = consulta.where('id', '<>', ignorar);
  const existente = await consulta.where(eb => eb.or([
    eb(sql<string>`lower(btrim(etiqueta))`, 'in', normalizados),
    eb(sql<string>`lower(btrim(codigo))`, 'in', normalizados),
  ])).executeTakeFirst();
  if (existente) throw new ApiError(409, 'estoque_duplicado', 'Já existe uma localização com essa identificação.');
}

function codigoInterno(etiqueta: string) {
  return etiqueta.length <= 100 ? etiqueta : 'localizacao-' + createHash('sha256').update(etiqueta.toLowerCase()).digest('hex');
}

async function obterLocal(db: Kysely<DB>, empresa: string, id: string) {
  const local = await db.selectFrom('estoque_locais').selectAll()
    .where('empresa_id', '=', empresa).where('id', '=', id).executeTakeFirst();
  if (!local) throw new ApiError(404, 'estoque_local', 'Local de estoque não encontrado.');
  return local;
}

export function registerEstoque(app: FastifyInstance, db: Kysely<DB>) {
  app.get('/api/estoque/locais', async (req) => {
    const { empresaId } = requireEmpresa(req.ctx);
    const { ativo } = z.object({ ativo: ativoFiltro }).parse(req.query);
    let busca = db.selectFrom('estoque_locais').selectAll().where('empresa_id', '=', empresaId);
    if (ativo !== undefined) busca = busca.where('ativo', '=', ativo);
    return { locais: await busca.orderBy('nome').orderBy('id').execute() };
  });

  app.post('/api/estoque/locais', async (req, reply) => {
    const { empresaId } = requireAdmin(req.ctx);
    const dados = localSchema.parse(req.body);
    if (dados.parent_id) await obterLocal(db, empresaId, dados.parent_id);
    const local = await db.insertInto('estoque_locais').values({ ...dados, empresa_id: empresaId })
      .returningAll().executeTakeFirstOrThrow().catch(validarDuplicidade);
    return reply.code(201).send({ local });
  });

  app.patch('/api/estoque/locais/:id', async (req) => {
    const { empresaId } = requireAdmin(req.ctx);
    const { id } = idSchema.parse(req.params);
    const dados = localSchema.partial().parse(req.body);
    const local = await db.transaction().execute(async (trx) => {
      // Serializa alterações de parentesco da empresa antes de procurar ciclos.
      await trx.selectFrom('empresas').select('id').where('id', '=', empresaId).forUpdate().executeTakeFirstOrThrow();
      await obterLocal(trx, empresaId, id);
      if (dados.parent_id) {
        await obterLocal(trx, empresaId, dados.parent_id);
        const { rows } = await sql<{ ciclo: boolean }>`
          with recursive ancestrais(id, parent_id) as (
            select id, parent_id from estoque_locais where empresa_id = ${empresaId} and id = ${dados.parent_id}
            union
            select l.id, l.parent_id from estoque_locais l join ancestrais a on a.parent_id = l.id
            where l.empresa_id = ${empresaId}
          )
          select exists(select 1 from ancestrais where id = ${id}) as ciclo
        `.execute(trx);
        if (rows[0]?.ciclo) throw new ApiError(409, 'estoque_ciclo', 'O local escolhido já faz parte desta hierarquia.');
      }
      return trx.updateTable('estoque_locais').set({ ...dados, atualizado_em: new Date() })
        .where('id', '=', id).where('empresa_id', '=', empresaId).returningAll().executeTakeFirstOrThrow();
    }).catch(validarDuplicidade);
    return { local };
  });

  app.get('/api/estoque/bins', async (req) => {
    const { empresaId } = requireEmpresa(req.ctx);
    const q = queryBins.parse(req.query);
    let busca = db.selectFrom('estoque_bins as b').where('b.empresa_id', '=', empresaId);
    if (q.ativo !== undefined) busca = busca.where('ativo', '=', q.ativo);
    if (q.local_id) busca = busca.where('local_id', '=', q.local_id);
    if (q.search) {
      const termo = termoBusca(q.search);
      busca = busca.where((eb) => eb.or([
        eb('codigo', 'ilike', termo), eb('nome', 'ilike', termo), eb('etiqueta', 'ilike', termo),
      ]));
    }
    if (q.vinculo) busca = busca.where(eb => {
      const temVinculo = eb.exists(eb.selectFrom('produto_localizacoes as pl').select('pl.id')
        .whereRef('pl.empresa_id', '=', 'b.empresa_id').whereRef('pl.bin_id', '=', 'b.id'));
      return q.vinculo === 'com' ? temVinculo : eb.not(temVinculo);
    });
    const [bins, count] = await Promise.all([
      busca.selectAll('b').select(eb => eb.selectFrom('produto_localizacoes as pl')
        .select(({ fn }) => fn.countAll().as('total')).whereRef('pl.empresa_id', '=', 'b.empresa_id').whereRef('pl.bin_id', '=', 'b.id').as('total_produtos'))
        .orderBy('ordem_coleta').orderBy('codigo').orderBy('id')
        .offset((q.page - 1) * q.pageSize).limit(q.pageSize).execute(),
      busca.select(({ fn }) => fn.countAll().as('total')).executeTakeFirst(),
    ]);
    return {
      bins: bins.map((bin) => ({ ...bin, total_produtos: Number(bin.total_produtos), capacidade: bin.capacidade === null ? null : Number(bin.capacidade) })),
      total: Number(count?.total ?? 0), page: q.page, pageSize: q.pageSize,
    };
  });

  app.post('/api/estoque/bins', async (req, reply) => {
    const { empresaId } = requireAdmin(req.ctx);
    const dados = binSchema.parse(req.body);
    const etiqueta = dados.etiqueta ?? dados.codigo;
    if (!etiqueta) throw new ApiError(422, 'etiqueta_obrigatoria', 'Informe o identificador da etiqueta.');
    const codigo = dados.codigo ?? codigoInterno(etiqueta);
    const bin = await db.transaction().execute(async trx => {
      await obterLocal(trx, empresaId, dados.local_id);
      await exigirIdentificacaoLivre(trx, empresaId, [etiqueta, codigo]);
      return trx.insertInto('estoque_bins').values({ ...dados, etiqueta, codigo, nome: dados.nome ?? [...etiqueta].slice(0, 120).join(''), empresa_id: empresaId })
        .returningAll().executeTakeFirstOrThrow();
    }).catch(validarDuplicidade);
    return reply.code(201).send({ bin });
  });

  app.patch('/api/estoque/bins/:id', async (req) => {
    const { empresaId } = requireAdmin(req.ctx);
    const { id } = idSchema.parse(req.params);
    const dados = binSchema.partial().parse(req.body);
    const bin = await db.transaction().execute(async trx => {
      if (dados.local_id) await obterLocal(trx, empresaId, dados.local_id);
      const aliases = [dados.etiqueta, dados.codigo].filter((a): a is string => !!a);
      if (aliases.length) await exigirIdentificacaoLivre(trx, empresaId, aliases, id);
      const encontrada = await trx.updateTable('estoque_bins').set({ ...dados, atualizado_em: new Date() })
        .where('id', '=', id).where('empresa_id', '=', empresaId).returningAll().executeTakeFirst();
      if (!encontrada) throw new ApiError(404, 'estoque_localizacao', 'Localização não encontrada.');
      return encontrada;
    }).catch(validarDuplicidade);
    return { bin };
  });

  app.get('/api/estoque/bins/:id/produtos', async req => {
    const { empresaId } = requireEmpresa(req.ctx);
    const { id } = idSchema.parse(req.params);
    const q = paginaSchema.parse(req.query);
    const localizacao = await db.selectFrom('estoque_bins').select('id').where('empresa_id', '=', empresaId).where('id', '=', id).executeTakeFirst();
    if (!localizacao) throw new ApiError(404, 'estoque_localizacao', 'Localização não encontrada.');
    let busca = db.selectFrom('produto_localizacoes as pl')
      .innerJoin('produtos as p', join => join.onRef('p.id', '=', 'pl.produto_id').onRef('p.empresa_id', '=', 'pl.empresa_id'))
      .where('pl.empresa_id', '=', empresaId).where('pl.bin_id', '=', id);
    if (q.search) busca = busca.where(eb => eb.or([eb('p.codigo', 'ilike', termoBusca(q.search!)), eb('p.nome', 'ilike', termoBusca(q.search!))]));
    const [produtos, contagem] = await Promise.all([
      busca.select(['p.id', 'p.codigo', 'p.nome', 'p.situacao', 'pl.id as posicao_id', 'pl.origem', 'pl.quantidade', 'pl.quantidade_reservada', 'pl.quantidade_validada'])
        .orderBy('p.nome').orderBy('p.id').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      busca.select(({ fn }) => fn.countAll().as('total')).executeTakeFirstOrThrow(),
    ]);
    return { produtos, total: Number(contagem.total), page: q.page, pageSize: q.pageSize };
  });

  app.get('/api/estoque/produtos-sem-localizacao', async req => {
    const { empresaId } = requireEmpresa(req.ctx);
    const q = paginaSchema.parse(req.query);
    let busca = db.selectFrom('produtos as p').where('p.empresa_id', '=', empresaId).where('p.situacao', '=', 'A')
      .where('p.excluido_bling_em', 'is', null).where(eb => eb.not(eb.exists(eb.selectFrom('produto_localizacoes as pl')
        .innerJoin('estoque_bins as b', join => join.onRef('b.empresa_id', '=', 'pl.empresa_id').onRef('b.id', '=', 'pl.bin_id'))
        .innerJoin('estoque_locais as l', join => join.onRef('l.empresa_id', '=', 'b.empresa_id').onRef('l.id', '=', 'b.local_id'))
        .select('pl.id').whereRef('pl.empresa_id', '=', 'p.empresa_id').whereRef('pl.produto_id', '=', 'p.id')
        .where('b.ativo', '=', true).where('l.ativo', '=', true))));
    if (q.search) busca = busca.where(eb => eb.or([eb('p.codigo', 'ilike', termoBusca(q.search!)), eb('p.nome', 'ilike', termoBusca(q.search!))]));
    const [produtos, contagem] = await Promise.all([
      busca.select(['p.id', 'p.codigo', 'p.nome']).orderBy('p.nome').orderBy('p.id')
        .limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      busca.select(({ fn }) => fn.countAll().as('total')).executeTakeFirstOrThrow(),
    ]);
    return { produtos, total: Number(contagem.total), page: q.page, pageSize: q.pageSize };
  });
}
