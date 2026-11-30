import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAdmin, requireEmpresa, ApiError } from '../authz/context.js';
import { encryptSecret, decryptSecret } from '@wms/db';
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

    const agora = new Date();
    const existente = await r.db
      .selectFrom('integracao_ml')
      .selectAll()
      .where('empresa_id', '=', c.empresaId)
      .where('client_id', '=', b.client_id)
      .executeTakeFirst();

    if (existente) {
      await r.db
        .updateTable('integracao_ml')
        .set({
          encrypted_client_secret: encryptSecret(b.client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY),
          atualizado_em: agora,
        })
        .where('id', '=', existente.id)
        .execute();
    } else {
      await r.db
        .insertInto('integracao_ml')
        .values({
          empresa_id: c.empresaId,
          client_id: b.client_id,
          encrypted_client_secret: encryptSecret(b.client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY),
          atualizado_em: agora,
        })
        .execute();
    }

    const state = Buffer.from(b.client_id).toString('base64');
    const url = new URL('https://auth.mercadolivre.com.br/authorization');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', b.client_id);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    return { authorizeUrl: url.toString(), redirectUri };
  });

  app.get('/api/integrations/ml/callback', async (req) => {
    const c = requireEmpresa(req.ctx);
    const query = z.object({ code: z.string(), state: z.string().optional() }).parse(req.query);

    const clientId = query.state ? Buffer.from(query.state, 'base64').toString('utf8') : undefined;
    if (!clientId) throw new ApiError(400, 'invalid_state', 'Parâmetro de estado inválido.');

    const existente = await r.db
      .selectFrom('integracao_ml')
      .selectAll()
      .where('empresa_id', '=', c.empresaId)
      .where('client_id', '=', clientId)
      .executeTakeFirst();
    if (!existente || !existente.encrypted_client_secret) {
      throw new ApiError(400, 'integracao_nao_encontrada', 'Integração ML não encontrada. Conecte novamente.');
    }

    const clientSecret = decryptSecret(
      existente.encrypted_client_secret,
      r.env.CREDENTIALS_ENCRYPTION_KEY,
    );
    const redirectUri = new URL('/api/integrations/ml/callback', r.env.APP_URL).href;

    // Troca o código por tokens (Mercado Livre usa application/x-www-form-urlencoded).
    const response = await fetch('https://api.mercadolibre.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        code: query.code,
        redirect_uri: redirectUri,
      }),
    });

    if (!response.ok) {
      const erro = await response.text();
      throw new ApiError(400, 'oauth_error', `Erro ao trocar código por token: ${erro}`);
    }

    const token = (await response.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      user_id?: string | number;
    };
    if (!token.access_token) throw new ApiError(400, 'oauth_error', 'Access token não retornado pelo Mercado Livre.');

    const agora = new Date();
    const conectadoEm = token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : agora;

    await r.db
      .updateTable('integracao_ml')
      .set({
        encrypted_access_token: encryptSecret(token.access_token, r.env.CREDENTIALS_ENCRYPTION_KEY),
        encrypted_refresh_token: token.refresh_token
          ? encryptSecret(token.refresh_token, r.env.CREDENTIALS_ENCRYPTION_KEY)
          : existente.encrypted_refresh_token,
        encrypted_client_secret: existente.encrypted_client_secret,
        user_id: token.user_id != null ? String(token.user_id) : existente.user_id,
        escopos: token.scope ? token.scope.split(' ') : existente.escopos,
        conectado_em: conectadoEm,
        atualizado_em: agora,
      })
      .where('id', '=', existente.id)
      .execute();

    await r.db.insertInto('auditoria').values({
      empresa_id: c.empresaId,
      usuario_id: c.userId,
      acao: 'ml.integracao.conectada',
      entidade_tipo: 'integracao',
      metadados: { client_id: clientId, user_id: token.user_id ?? null },
    }).execute();

    // Importa as remessas Full assim que a conta é conectada.
    const job = await r.queues['wms-sync-ml'].add(
      'import',
      { empresaId: c.empresaId },
      { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
    );

    return new Response(
      `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Mercado Livre conectado</title></head>
<body>
  <h2>✅ Mercado Livre conectado com sucesso!</h2>
  <p>A importação das remessas Full foi iniciada automaticamente.</p>
  <p>Job de importação: <code>${job.id}</code></p>
  <script>setTimeout(() => { window.close(); }, 3000);</script>
</body>
</html>`,
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
    );
  });

  app.get('/api/integrations/ml/syncs', async (req) => {
    const c = requireEmpresa(req.ctx);
    const rows = await r.db
      .selectFrom('sincronizacao_log')
      .selectAll()
      .where('empresa_id', '=', c.empresaId)
      .where('provedor', '=', 'ml')
      .orderBy('iniciado_em', 'desc')
      .limit(20)
      .execute();
    return rows;
  });

  app.get('/api/remessas-full', async (req) => {
    const c = requireEmpresa(req.ctx);
    const { page, pageSize, search } = z.object({ page: z.coerce.number().default(1), pageSize: z.coerce.number().default(20), search: z.string().optional() }).parse(req.query);
    const base = r.db.selectFrom('remessas_full').where('empresa_id', '=', c.empresaId);
    const filtrado = search ? base.where('id_remessa_ml', 'ilike', `%${search}%`) : base;
    const [items, total] = await Promise.all([
      filtrado.selectAll().orderBy('criado_em', 'desc').limit(pageSize).offset((page - 1) * pageSize).execute(),
      filtrado.select((eb) => eb.fn.countAll<number>().as('total')).executeTakeFirst(),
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
