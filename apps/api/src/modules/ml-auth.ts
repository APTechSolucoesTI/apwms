import { decryptSecret, encryptSecret, sql, type DB } from '@wms/db';
import type { Kysely, Selectable } from 'kysely';
import { z } from 'zod';
import { ApiError } from '../authz/context.js';

const apiMl = 'https://api.mercadolibre.com';
const tempoLimiteMl = 6_000;
const identificador = z.union([z.string().regex(/^[1-9]\d*$/), z.int().positive()]).transform(String);
const usuarioMl = z.object({ id: identificador, site_id: z.string().regex(/^[A-Z]{3}$/) });
const respostaOAuth = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  user_id: identificador,
  token_type: z.string().regex(/^bearer$/i).optional(),
  scope: z.string().optional(),
});

export const camposDiagnosticoMl = ['id', 'nome', 'client_id', 'user_id', 'encrypted_access_token', 'encrypted_refresh_token', 'escopos'] as const;
type ContaDiagnostico = Pick<Selectable<DB['integracao_ml']>, (typeof camposDiagnosticoMl)[number]>;
type Renovacao = 'desnecessaria' | 'reutilizou' | 'renovada' | 'reconectar' | 'temporariamente_indisponivel' | 'resposta_invalida';

type Credenciais = {
  accessToken: string;
  escopos: string[] | null;
  refreshDisponivel: boolean;
};

async function consultarUsuario(accessToken: string, enviar: typeof fetch): Promise<Response> {
  try {
    return await enviar(`${apiMl}/users/me`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(tempoLimiteMl),
    });
  } catch {
    throw new ApiError(502, 'ml_indisponivel', 'Não foi possível consultar o Mercado Livre. Tente novamente.');
  }
}

async function renovarCredenciais(
  db: Kysely<DB>, empresaId: string, anterior: ContaDiagnostico, chave: string, enviar: typeof fetch,
): Promise<{ estado: Renovacao; credenciais?: Credenciais }> {
  return db.transaction().execute(async (trx) => {
    // O refresh token é de uso único. Confira a versão atual após adquirir o bloqueio.
    await sql`SET LOCAL lock_timeout = '8s'`.execute(trx);
    const conta = await trx.selectFrom('integracao_ml')
      .select([...camposDiagnosticoMl, 'encrypted_client_secret'])
      .where('id', '=', anterior.id).where('empresa_id', '=', empresaId).forUpdate().executeTakeFirst();
    if (!conta || conta.client_id !== anterior.client_id || conta.user_id !== anterior.user_id) {
      throw new ApiError(409, 'conexao_alterada', 'A conexão do Mercado Livre mudou. Execute o diagnóstico novamente.');
    }
    if (!conta.encrypted_access_token || !conta.user_id) return { estado: 'reconectar' };
    if (conta.encrypted_access_token !== anterior.encrypted_access_token) {
      return {
        estado: 'reutilizou',
        credenciais: {
          accessToken: decryptSecret(conta.encrypted_access_token, chave), escopos: conta.escopos,
          refreshDisponivel: !!conta.encrypted_refresh_token,
        },
      };
    }
    if (!conta.encrypted_refresh_token || !conta.encrypted_client_secret) return { estado: 'reconectar' };

    let response: Response;
    try {
      response = await enviar(`${apiMl}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'refresh_token', client_id: conta.client_id,
          client_secret: decryptSecret(conta.encrypted_client_secret, chave),
          refresh_token: decryptSecret(conta.encrypted_refresh_token, chave),
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(tempoLimiteMl),
      });
    } catch {
      return { estado: 'temporariamente_indisponivel' };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { estado: response.status === 429 || response.status >= 500 ? 'temporariamente_indisponivel' : 'reconectar' };
    }
    const token = respostaOAuth.safeParse(await response.json().catch(() => null));
    if (!token.success || token.data.user_id !== conta.user_id) return { estado: 'resposta_invalida' };

    const escopos = token.data.scope?.split(/\s+/).filter(Boolean) ?? conta.escopos;
    await trx.updateTable('integracao_ml').set({
      encrypted_access_token: encryptSecret(token.data.access_token, chave),
      encrypted_refresh_token: encryptSecret(token.data.refresh_token, chave),
      escopos,
      atualizado_em: new Date(),
    }).where('id', '=', conta.id).where('empresa_id', '=', empresaId).execute();
    return { estado: 'renovada', credenciais: { accessToken: token.data.access_token, escopos, refreshDisponivel: true } };
  });
}

export async function diagnosticarContaMl(
  db: Kysely<DB>, empresaId: string, conta: ContaDiagnostico, chave: string, enviar: typeof fetch = fetch,
) {
  if (!conta.encrypted_access_token) {
    throw new ApiError(409, 'autorizacao_pendente', 'A conta ainda não foi autorizada no Mercado Livre.');
  }
  let credenciais: Credenciais = {
    accessToken: decryptSecret(conta.encrypted_access_token, chave),
    escopos: conta.escopos,
    refreshDisponivel: !!conta.encrypted_refresh_token,
  };
  let resposta = await consultarUsuario(credenciais.accessToken, enviar);
  let renovacao: Renovacao = 'desnecessaria';
  if (resposta.status === 401) {
    await resposta.body?.cancel().catch(() => undefined);
    const tentativa = await renovarCredenciais(db, empresaId, conta, chave, enviar);
    renovacao = tentativa.estado;
    if (tentativa.credenciais) {
      credenciais = tentativa.credenciais;
      resposta = await consultarUsuario(credenciais.accessToken, enviar);
    }
  }
  const usuario = resposta.ok ? usuarioMl.safeParse(await resposta.json().catch(() => null)) : null;
  if (!resposta.ok && !resposta.bodyUsed) await resposta.body?.cancel().catch(() => undefined);
  return {
    conexao: conta.nome,
    access_token_valido: usuario?.success === true && usuario.data.id === conta.user_id && usuario.data.site_id === 'MLB',
    usuario_status: resposta.status,
    site_id: usuario?.success ? usuario.data.site_id : null,
    escopos: credenciais.escopos,
    acesso_leitura: credenciais.escopos?.includes('read') ?? false,
    renovacao_disponivel: credenciais.refreshDisponivel,
    renovacao,
  };
}
