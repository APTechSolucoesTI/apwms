import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireEmpresa, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';

const connectSchema = z.object({
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
});

export function registerMl(app: FastifyInstance, r: Resources) {
  app.get('/api/integrations/ml', async (req) => {
    const c = requireEmpresa(req.ctx);
    const row = await r.db
      .selectFrom('integracao_ml')
      .select(['id', 'client_id', 'user_id', 'conectado_em', 'atualizado_em', 'escopos'])
      .where('empresa_id', '=', c.empresaId)
      .executeTakeFirst();
    return { conectado: !!row, integracao: row };
  });

  app.post('/api/integrations/ml/connect', async (req) => {
    const c = requireAdmin(req.ctx);
    const b = connectSchema.parse(req.body);
    const redirectUri = new URL('/api/integrations/ml/callback', r.env.APP_URL).href;
    const url = new URL('https://auth.mercadolivre.com.br/authorization');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', b.client_id);
    url.searchParams.set('redirect_uri', redirectUri);
    return { authorizeUrl: url.toString(), redirectUri };
  });

  app.get('/api/integrations/ml/callback', async (req) => {
    const c = requireEmpresa(req.ctx);
    throw new ApiError(501, 'not_implemented', 'Troca de código ML ainda não implementada.');
  });

  app.get('/api/remessas-full', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { page, pageSize, search } = z.object({ page: z.coerce.number().default(1), pageSize: z.coerce.number().default(20), search: z.string().optional() }).parse(req.query);
    const base = r.db.selectFrom('remessas_full').where('empresa_id', '=', c.empresaId);
    const filtrado = search ? base.where('id_remessa_ml', 'ilike', `%${search}%`) : base;
    const [items, total] = await Promise.all([
      filtrado.selectAll().orderBy('criado_em', 'desc').limit(pageSize).offset((page - 1) * pageSize).execute(),
      filtrado.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirst(),
    ]);
    return { items, total: Number(total?.total ?? 0), page, pageSize };
  });

  app.get('/api/remessas-full/:id', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const remessa = await r.db.selectFrom('remessas_full').selectAll().where('id', '=', id).where('empresa_id', '=', c.empresaId).executeTakeFirst();
    if (!remessa) throw new ApiError(404, 'not_found', 'Remessa não encontrada.');
    const itens = await r.db.selectFrom('remessa_itens').selectAll().where('remessa_id', '=', id).execute();
    const volumes = await r.db.selectFrom('remessa_volumes').selectAll().where('remessa_id', '=', id).execute();
    return { remessa, itens, volumes };
  });

  app.post('/api/remessas-full/importar', async (req) => {
    const c = requireAdmin(req.ctx);
    const job = await r.queues['wms-sync-ml'].add('import', { empresaId: c.empresaId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });
    await r.db.insertInto('auditoria').values({
      empresa_id: c.empresaId,
      usuario_id: c.userId,
      acao: 'ml.import.solicitado',
      entidade_tipo: 'integracao',
      metadados: { job_id: job.id ?? null },
    }).execute();
    return { ok: true, jobId: job.id ?? null };
  });

  app.post('/api/remessas-full/:id/baixar-etiquetas', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const remessa = await r.db.selectFrom('remessas_full').select('id').where('id', '=', id).where('empresa_id', '=', c.empresaId).executeTakeFirst();
    if (!remessa) throw new ApiError(404, 'not_found', 'Remessa não encontrada.');
    const job = await r.queues['wms-imprimir-etiquetas'].add('baixar', { remessaId: id, empresaId: c.empresaId }, { attempts: 3, backoff: { type: 'exponential', delay: 5000 } });
    return { ok: true, jobId: job.id ?? null };
  });
}
