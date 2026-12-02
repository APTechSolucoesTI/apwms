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
  codigo: z.string().trim().min(1).max(100),
  nome: z.string().trim().min(1).max(120),
  etiqueta: z.string().trim().min(1).max(200).nullish(),
  ativo: z.boolean().optional(),
  ordem_coleta: z.number().int().min(0).max(2_147_483_647).optional(),
  capacidade: z.number().min(0).max(99_999_999_999.999).nullish(),
});
const queryBins = z.object({
  local_id: z.uuid().optional(),
  ativo: ativoFiltro,
  search: z.string().trim().max(150).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(10).max(100).default(10),
});

function validarDuplicidade(error: unknown): never {
  if (error instanceof Error && 'code' in error && error.code === '23505') {
    throw new ApiError(409, 'estoque_duplicado', 'Nome, código ou etiqueta já utilizado neste cadastro.');
  }
  throw error;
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
    let busca = db.selectFrom('estoque_bins').where('empresa_id', '=', empresaId);
    if (q.ativo !== undefined) busca = busca.where('ativo', '=', q.ativo);
    if (q.local_id) busca = busca.where('local_id', '=', q.local_id);
    if (q.search) {
      const termo = '%' + q.search.replace(/[\\%_]/g, (char) => '\\' + char) + '%';
      busca = busca.where((eb) => eb.or([
        eb('codigo', 'ilike', termo), eb('nome', 'ilike', termo), eb('etiqueta', 'ilike', termo),
      ]));
    }
    const [bins, count] = await Promise.all([
      busca.selectAll().orderBy('ordem_coleta').orderBy('codigo').orderBy('id')
        .offset((q.page - 1) * q.pageSize).limit(q.pageSize).execute(),
      busca.select(({ fn }) => fn.countAll().as('total')).executeTakeFirst(),
    ]);
    return {
      bins: bins.map((bin) => ({ ...bin, capacidade: bin.capacidade === null ? null : Number(bin.capacidade) })),
      total: Number(count?.total ?? 0), page: q.page, pageSize: q.pageSize,
    };
  });

  app.post('/api/estoque/bins', async (req, reply) => {
    const { empresaId } = requireAdmin(req.ctx);
    const dados = binSchema.parse(req.body);
    await obterLocal(db, empresaId, dados.local_id);
    const bin = await db.insertInto('estoque_bins').values({ ...dados, empresa_id: empresaId })
      .returningAll().executeTakeFirstOrThrow().catch(validarDuplicidade);
    return reply.code(201).send({ bin });
  });

  app.patch('/api/estoque/bins/:id', async (req) => {
    const { empresaId } = requireAdmin(req.ctx);
    const { id } = idSchema.parse(req.params);
    const dados = binSchema.partial().parse(req.body);
    if (dados.local_id) await obterLocal(db, empresaId, dados.local_id);
    const bin = await db.updateTable('estoque_bins').set({ ...dados, atualizado_em: new Date() })
      .where('id', '=', id).where('empresa_id', '=', empresaId)
      .returningAll().executeTakeFirst().catch(validarDuplicidade);
    if (!bin) throw new ApiError(404, 'estoque_bin', 'BIN não encontrado.');
    return { bin };
  });
}
