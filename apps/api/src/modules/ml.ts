import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { requireAdmin, requireEmpresa, ApiError } from '../authz/context.js';
import { encryptSecret, decryptSecret } from '@wms/db';
import type { Resources } from './resources.js';

const connectSchema = z.object({
  /** Nome da conta ML (ex.: "Mercado Livre Nadel"). */
  nome: z.string().trim().min(1).max(80).default('Mercado Livre'),
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
});

const mlIdentifier = z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).transform(String);
const oauthStateSchema = z.object({
  integracaoId: z.string().uuid(),
  clientId: z.string().min(1),
  encryptedSecret: z.string().min(1),
});
const mlTokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  user_id: mlIdentifier,
});
function oauthStateKey(sessionHash: string, state: string) {
  return 'oauth:ml:' + sessionHash + ':' + state;
}

export function registerMl(app: FastifyInstance, r: Resources) {
  /**
   * Lista as contas Mercado Livre da empresa.
   *
   * Assim como o Bling, cada conta ML tem credencial, token e webhook
   * próprios. O catálogo do WMS (produtos) vem do Bling; o ML entra
   * pelas remessas Full e pelos vínculos MLB↔SKU.
   */
  app.get('/api/integrations/ml', async (req) => {
    const c = requireEmpresa(req.ctx);
    const rows = await r.db
      .selectFrom('integracao_ml')
      .select([
        'id',
        'nome',
        'client_id',
        'user_id',
        'conectado_em',
        'atualizado_em',
        'escopos',
        'encrypted_access_token',
      ])
      .where('empresa_id', '=', c.empresaId)
      .orderBy('nome', 'asc')
      .execute();

    const [totalRemessas, ultimaSync] = await Promise.all([
      r.db
        .selectFrom('remessas_full')
        .select((eb) => eb.fn.countAll<number>().as('total'))
        .where('empresa_id', '=', c.empresaId)
        .executeTakeFirst(),
      r.db
        .selectFrom('sincronizacao_log')
        .selectAll()
        .where('empresa_id', '=', c.empresaId)
        .where('provedor', '=', 'ml')
        .orderBy('iniciado_em', 'desc')
        .limit(1)
        .executeTakeFirst(),
    ]);

    const conexoes = rows.map((row) => ({
      id: row.id,
      nome: row.nome,
      client_id: row.client_id,
      user_id: row.user_id,
      conectado: !!row.encrypted_access_token,
      conectado_em: row.conectado_em,
      atualizado_em: row.atualizado_em,
      escopos: row.escopos,
    }));
    return {
      conexoes,
      conectado: conexoes.some((conexao) => conexao.conectado),
      integracao: conexoes[0] ?? null,
      remessas: Number(totalRemessas?.total ?? 0),
      ultima_sincronizacao: ultimaSync ?? null,
    };
  });

  /** Renomeia uma conta ML. */
  app.patch('/api/integrations/ml/:id', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const b = z.object({ nome: z.string().trim().min(1).max(80) }).parse(req.body);
    const row = await r.db
      .updateTable('integracao_ml')
      .set({ nome: b.nome, atualizado_em: new Date() })
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .returning(['id', 'nome'])
      .executeTakeFirst();
    if (!row) throw new ApiError(404, 'not_found', 'Conta Mercado Livre não encontrada.');
    return row;
  });

  /** Remove uma conta ML. */
  app.delete('/api/integrations/ml/:id', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const row = await r.db
      .deleteFrom('integracao_ml')
      .where('id', '=', id)
      .where('empresa_id', '=', c.empresaId)
      .returning('id')
      .executeTakeFirst();
    if (!row) throw new ApiError(404, 'not_found', 'Conta Mercado Livre não encontrada.');
    return { ok: true };
  });

  app.post('/api/integrations/ml/connect', async (req) => {
    const c = requireAdmin(req.ctx);
    const b = connectSchema.parse(req.body);
    const redirectUri = new URL('/api/integrations/ml/callback', r.env.APP_URL).href;

    const existente = await r.db
      .selectFrom('integracao_ml')
      .select('id')
      .where('empresa_id', '=', c.empresaId)
      .where('nome', '=', b.nome)
      .executeTakeFirst();
    const criada = existente ?? await r.db
      .insertInto('integracao_ml')
      .values({ empresa_id: c.empresaId, nome: b.nome, client_id: b.client_id })
      .returning('id')
      .executeTakeFirstOrThrow();

    const state = randomBytes(32).toString('base64url');
    await r.redis.set(oauthStateKey(c.sessionHash, state), JSON.stringify({
      integracaoId: criada.id,
      clientId: b.client_id,
      encryptedSecret: encryptSecret(b.client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY),
    }), 'EX', 600);

    const url = new URL('https://auth.mercadolivre.com.br/authorization');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', b.client_id);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    return { authorizeUrl: url.toString(), redirectUri };
  });

  app.get('/api/integrations/ml/callback', async (req, reply) => {
    const c = requireAdmin(req.ctx);
    const query = z.object({
      code: z.string().min(1).optional(),
      state: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
    }).parse(req.query);

    const salvo = await r.redis.getdel(oauthStateKey(c.sessionHash, query.state));
    if (!salvo) throw new ApiError(400, 'oauth_state_invalido', 'A autorização expirou ou já foi utilizada. Conecte novamente.');
    if (!query.code) throw new ApiError(400, 'oauth_negado', 'A autorização do Mercado Livre não foi concluída.');
    const state = oauthStateSchema.parse(JSON.parse(salvo));
    const existente = await r.db
      .selectFrom('integracao_ml')
      .select('id')
      .where('id', '=', state.integracaoId)
      .where('empresa_id', '=', c.empresaId)
      .executeTakeFirst();
    if (!existente)
      throw new ApiError(400, 'integracao_nao_encontrada', 'Integração ML não encontrada. Conecte novamente.');

    const response = await fetch('https://api.mercadolibre.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: state.clientId,
        client_secret: decryptSecret(state.encryptedSecret, r.env.CREDENTIALS_ENCRYPTION_KEY),
        code: query.code,
        redirect_uri: new URL('/api/integrations/ml/callback', r.env.APP_URL).href,
      }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw new ApiError(502, 'oauth_indisponivel', 'Não foi possível consultar o Mercado Livre. Conecte novamente.');
    });
    if (!response.ok)
      throw new ApiError(400, 'oauth_error', 'O Mercado Livre recusou a autorização. Confira os dados do aplicativo e conecte novamente.');

    const token = mlTokenSchema.safeParse(await response.json().catch(() => null));
    if (!token.success)
      throw new ApiError(502, 'oauth_resposta_invalida', 'O Mercado Livre retornou uma autorização incompleta. Conecte novamente.');

    const agora = new Date();
    await r.db.transaction().execute(async (trx) => {
      const atualizada = await trx
        .updateTable('integracao_ml')
        .set({
          client_id: state.clientId,
          encrypted_access_token: encryptSecret(token.data.access_token, r.env.CREDENTIALS_ENCRYPTION_KEY),
          encrypted_refresh_token: token.data.refresh_token
            ? encryptSecret(token.data.refresh_token, r.env.CREDENTIALS_ENCRYPTION_KEY)
            : null,
          encrypted_client_secret: state.encryptedSecret,
          user_id: token.data.user_id,
          escopos: token.data.scope?.split(/\s+/).filter(Boolean) ?? null,
          conectado_em: agora,
          atualizado_em: agora,
        })
        .where('id', '=', existente.id)
        .where('empresa_id', '=', c.empresaId)
        .returning('id')
        .executeTakeFirst();
      if (!atualizada)
        throw new ApiError(404, 'integracao_nao_encontrada', 'Integração ML não encontrada.');
      await trx.insertInto('auditoria').values({
        empresa_id: c.empresaId,
        usuario_id: c.userId,
        acao: 'ml.integracao.conectada',
        entidade_tipo: 'integracao',
        metadados: { client_id: state.clientId, user_id: token.data.user_id },
      }).execute();
    });

    return reply.header('Cache-Control', 'no-store').redirect('/settings/integracao', 303);
  });

  app.post('/api/integrations/ml/diagnostico', async (req) => {
    const c = requireAdmin(req.ctx);
    const { integracaoId } = z
      .object({ integracaoId: z.string().uuid().optional() })
      .parse(req.body ?? {});
    const base = r.db
      .selectFrom('integracao_ml')
      .select(['nome', 'encrypted_access_token', 'user_id', 'escopos'])
      .where('empresa_id', '=', c.empresaId);
    const row = integracaoId
      ? await base.where('id', '=', integracaoId).executeTakeFirst()
      : await base.orderBy('conectado_em', 'desc').executeTakeFirst();

    if (!row) throw new ApiError(404, 'nao_integrado', 'Nenhuma conta Mercado Livre cadastrada.');
    if (!row.encrypted_access_token)
      throw new ApiError(409, 'autorizacao_pendente', 'A conta ainda não foi autorizada no Mercado Livre.');

    const accessToken = decryptSecret(row.encrypted_access_token, r.env.CREDENTIALS_ENCRYPTION_KEY);
    const response = await fetch('https://api.mercadolibre.com/users/me', {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw new ApiError(502, 'ml_indisponivel', 'Não foi possível consultar o Mercado Livre. Tente novamente.');
    });
    const usuario = response.ok
      ? z.object({ id: mlIdentifier }).safeParse(await response.json().catch(() => null))
      : null;
    return {
      conexao: row.nome,
      access_token_valido: usuario?.success === true && usuario.data.id === row.user_id,
      usuario_status: response.status,
      escopos: row.escopos,
    };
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
    requireAdmin(req.ctx);
    throw new ApiError(422, 'planejamento_full_indisponivel', 'A sincronização automática aguarda um recurso oficial para consultar os envios planejados no Seller Center.');
  });

  app.post('/api/remessas-full/:id/baixar-etiquetas', async (req) => {
    const c = requireAdmin(req.ctx);
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const remessa = await r.db.selectFrom('remessas_full').select('id').where('id', '=', id).where('empresa_id', '=', c.empresaId).executeTakeFirst();
    if (!remessa) throw new ApiError(404, 'not_found', 'Remessa não encontrada.');
    throw new ApiError(422, 'etiquetas_seller_center', 'Obtenha as etiquetas da remessa em Gestão de envios Full no Seller Center.');
  });
}
