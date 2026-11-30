import type { FastifyInstance } from 'fastify';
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

    return {
      conexoes: rows.map((row) => ({
        id: row.id,
        nome: row.nome,
        client_id: row.client_id,
        user_id: row.user_id,
        conectado: !!row.encrypted_access_token,
        conectado_em: row.conectado_em,
        atualizado_em: row.atualizado_em,
        escopos: row.escopos,
      })),
      // Compatibilidade com a versão anterior da tela.
      conectado: rows.some((row) => !!row.encrypted_access_token),
      integracao: rows[0] ?? null,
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

    const agora = new Date();
    // A chave da conexão é o nome: recriar com o mesmo nome atualiza a conta.
    const existente = await r.db
      .selectFrom('integracao_ml')
      .selectAll()
      .where('empresa_id', '=', c.empresaId)
      .where('nome', '=', b.nome)
      .executeTakeFirst();

    let integracaoId: string;
    if (existente) {
      integracaoId = existente.id;
      await r.db
        .updateTable('integracao_ml')
        .set({
          client_id: b.client_id,
          encrypted_client_secret: encryptSecret(b.client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY),
          atualizado_em: agora,
        })
        .where('id', '=', existente.id)
        .execute();
    } else {
      const criada = await r.db
        .insertInto('integracao_ml')
        .values({
          empresa_id: c.empresaId,
          nome: b.nome,
          client_id: b.client_id,
          encrypted_client_secret: encryptSecret(b.client_secret, r.env.CREDENTIALS_ENCRYPTION_KEY),
          atualizado_em: agora,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      integracaoId = criada.id;
    }

    // O state leva o id da integração (base64url) para que o callback funcione
    // mesmo sem cookie de sessão.
    const state = Buffer.from(JSON.stringify({ integracaoId, clientId: b.client_id })).toString(
      'base64url',
    );
    const url = new URL('https://auth.mercadolivre.com.br/authorization');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', b.client_id);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    return { authorizeUrl: url.toString(), redirectUri };
  });

  app.get('/api/integrations/ml/callback', async (req) => {
    const query = z.object({ code: z.string(), state: z.string().optional() }).parse(req.query);

    // O state carrega { integracaoId, clientId } em base64url.
    const state = z
      .object({ integracaoId: z.string().uuid(), clientId: z.string().min(1) })
      .parse(
        JSON.parse(Buffer.from(query.state ?? '', 'base64url').toString('utf8') || '{}') as unknown,
      );

    const existente = await r.db
      .selectFrom('integracao_ml')
      .selectAll()
      .where('id', '=', state.integracaoId)
      .executeTakeFirst();
    if (!existente || !existente.encrypted_client_secret) {
      throw new ApiError(400, 'integracao_nao_encontrada', 'Integração ML não encontrada. Conecte novamente.');
    }

    const clientId = state.clientId;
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
        // conectado_em é o momento da autorização (a tela mostra "Autorizado em ...").
        conectado_em: agora,
        atualizado_em: agora,
      })
      .where('id', '=', existente.id)
      .execute();

    await r.db.insertInto('auditoria').values({
      empresa_id: existente.empresa_id,
      usuario_id: req.ctx?.userId ?? null,
      acao: 'ml.integracao.conectada',
      entidade_tipo: 'integracao',
      metadados: { client_id: clientId, user_id: token.user_id ?? null },
    }).execute();

    // Importa as remessas Full assim que a conta é conectada.
    const job = await r.queues['wms-sync-ml'].add(
      'import',
      { empresaId: existente.empresa_id },
      { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
    );

    return new Response(
      `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Mercado Livre conectado</title></head>
<body style="font-family:system-ui,sans-serif;padding:2rem;text-align:center">
  <h2>✅ Mercado Livre conectado com sucesso!</h2>
  <p>Conexão <strong>${existente.nome}</strong> autorizada.</p>
  <p>A importação das remessas Full foi iniciada automaticamente.</p>
  <p>Job de importação: <code>${job.id}</code></p>
  <p><a href="/_app/settings/integracao">Ver o status</a></p>
</body>
</html>`,
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
    );
  });

  /**
   * Diagnóstico da conta ML: testa o token chamando a API do Mercado Livre.
   * Mostra o motivo exato de a importação de remessas não funcionar.
   */
  app.post('/api/integrations/ml/diagnostico', async (req) => {
    const c = requireAdmin(req.ctx);
    const { integracaoId } = z
      .object({ integracaoId: z.string().uuid().optional() })
      .parse(req.body ?? {});
    const base = r.db
      .selectFrom('integracao_ml')
      .selectAll()
      .where('empresa_id', '=', c.empresaId);
    const row = integracaoId
      ? await base.where('id', '=', integracaoId).executeTakeFirst()
      : await base.orderBy('conectado_em', 'desc').executeTakeFirst();

    if (!row) throw new ApiError(404, 'nao_integrado', 'Nenhuma conta Mercado Livre cadastrada.');
    if (!row.encrypted_access_token)
      throw new ApiError(409, 'autorizacao_pendente', 'A conta ainda não foi autorizada no Mercado Livre.');

    const accessToken = decryptSecret(row.encrypted_access_token, r.env.CREDENTIALS_ENCRYPTION_KEY);
    const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };

    const testar = async (nome: string, url: string) => {
      try {
        const resposta = await fetch(url, { headers });
        const texto = await resposta.text();
        return { status: resposta.status, texto: texto.slice(0, 400) };
      } catch (error) {
        return { status: 0, texto: error instanceof Error ? error.message : String(error) };
      }
    };

    const usuario = await testar('usuario', 'https://api.mercadolibre.com/users/me');
    const operacoes = await testar(
      'operacoes',
      'https://api.mercadolibre.com/stock/fulfillment/operations/inbound',
    );

    return {
      conexao: row.nome,
      access_token_valido: usuario.status === 200,
      usuario_status: usuario.status,
      usuario_retorno: usuario.texto,
      operacoes_status: operacoes.status,
      operacoes_retorno: operacoes.texto,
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
