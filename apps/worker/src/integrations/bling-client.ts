import { BlingRateLimiter, decryptSecret, encryptSecret, recordBlingThrottle, type DB } from '@wms/db';
import type { Kysely } from 'kysely';

export const BLING_API_BASE = 'https://api.bling.com.br/Api/v3';
// Atenção: o host do token é api.bling.com.br (o authorize é www.bling.com.br).
export const BLING_TOKEN_URL = 'https://api.bling.com.br/Api/v3/oauth/token';
export const BLING_AUTHORIZE_URL = 'https://www.bling.com.br/Api/v3/oauth/authorize';

export class BlingApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly reason: string,
    readonly body?: unknown,
  ) {
    super(
      statusCode === 403
        ? 'Escopo insuficiente no aplicativo Bling. Revise as permissões e reautorize.'
        : statusCode === 401
          ? 'Token do Bling expirou ou foi revogado. Reconecte a integração.'
          : statusCode === 429
            ? 'Limite de requisições do Bling atingido. A sincronização será retomada.'
            : `O Bling respondeu ${statusCode}.`,
    );
  }
}

export function isBlingApiError(error: unknown): error is BlingApiError {
  return error instanceof BlingApiError;
}

export type BlingToken = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
};

export type BlingAuth = {
  empresaId: string;
  integrationId: string;
  /** Nome da conexão (ex.: "Nadel CNC"). */
  nome: string;
  accessToken: string;
  refreshToken: string | null;
  clientId: string;
  clientSecret: string;
  accountId: string | null;
  idLoja: string | null;
};

type TokenRow = {
  id: string;
  empresa_id: string;
  nome: string;
  client_id: string;
  encrypted_access_token: string | null;
  encrypted_refresh_token: string | null;
  encrypted_client_secret: string | null;
  escopos: string[] | null;
  empresa_bling_id: string | null;
  conectado_em: Date | null;
  atualizado_em: Date;
};

export async function readBlingAuth(
  db: Kysely<DB>,
  empresaId: string,
  encryptionKey: string,
  integracaoId?: string,
): Promise<BlingAuth | null> {
  // Com várias conexões (uma por unidade), a sincronização precisa ser
  // escopada: sem integracaoId, usa a primeira conexão autorizada.
  const base = db.selectFrom('integracao_bling').selectAll().where('empresa_id', '=', empresaId);
  const row = integracaoId
    ? await base.where('id', '=', integracaoId).executeTakeFirst()
    : await base.orderBy('conectado_em', 'desc').executeTakeFirst();
  if (!row || !row.encrypted_access_token) return null;
  return {
    empresaId,
    integrationId: row.id,
    nome: row.nome,
    accessToken: decryptSecret(row.encrypted_access_token, encryptionKey),
    refreshToken: row.encrypted_refresh_token
      ? decryptSecret(row.encrypted_refresh_token, encryptionKey)
      : null,
    clientId: row.client_id,
    accountId: row.empresa_bling_id,
    clientSecret: row.encrypted_client_secret
      ? decryptSecret(row.encrypted_client_secret, encryptionKey)
      : '',
    idLoja: null,
  };
}

async function refreshAccessToken(
  db: Kysely<DB>,
  row: TokenRow,
  clientSecret: string,
  encryptionKey: string,
  limiter: BlingRateLimiter,
): Promise<string> {
  if (!row.encrypted_refresh_token) throw new BlingApiError(401, 'refresh_token ausente');
  const refreshToken = decryptSecret(row.encrypted_refresh_token, encryptionKey);
  const url = new URL(BLING_TOKEN_URL);
  const params = new URLSearchParams();
  params.set('grant_type', 'refresh_token');
  params.set('refresh_token', refreshToken);
  // O Bling exige Basic Auth (client_id:client_secret) na renovação.
  const basicAuth = Buffer.from(`${row.client_id}:${clientSecret}`).toString('base64');
  await limiter.take();
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: '1.0',
      'enable-jwt': '1',
      Authorization: `Basic ${basicAuth}`,
    },
    body: params,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) await throwBlingResponse(response, limiter, 'Falha ao renovar token do Bling');
  const token = (await response.json()) as BlingToken;
  if (!token.access_token) throw new BlingApiError(502, 'Token ausente na resposta do Bling');
  await db
    .updateTable('integracao_bling')
    .set({
      encrypted_access_token: encryptSecret(token.access_token, encryptionKey),
      encrypted_refresh_token: token.refresh_token
        ? encryptSecret(token.refresh_token, encryptionKey)
        : row.encrypted_refresh_token,
      escopos: token.scope ? token.scope.split(' ') : row.escopos,
      atualizado_em: new Date(),
    })
    .where('id', '=', row.id)
    .execute();
  return token.access_token;
}

export type BlingRequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: Record<string, string | number | boolean | undefined | Array<string | number>>;
  body?: unknown;
  /** Rotas que não devem tentar renovar o token (ex.: OAuth). */
  semRenovacao?: boolean;
};

async function throwBlingResponse(
  response: Response,
  limiter: BlingRateLimiter,
  reason: string,
): Promise<never> {
  if (response.status === 429) {
    throw await recordBlingThrottle(response, limiter);
  }
  throw new BlingApiError(response.status, reason);
}

/**
 * Cliente HTTP do Bling com renovação automática de token, controle de taxa,
 * orçamento diário e tratamento de 429.
 */
export class BlingClient {
  private accessToken: string;
  private used = 0;

  constructor(
    private readonly db: Kysely<DB>,
    private readonly auth: BlingAuth,
    private readonly clientSecret: string,
    private readonly encryptionKey: string,
    private readonly limiter: BlingRateLimiter,
    private readonly orcamentoDiario: number,
  ) {
    this.accessToken = auth.accessToken;
  }

  /** Quantas requisições esta integração já fez hoje. */
  get requisicoesUsadas(): number {
    return this.used;
  }

  get limiteDiario(): number {
    return this.orcamentoDiario;
  }

  async request<T = unknown>(path: string, options: BlingRequestOptions = {}): Promise<T> {
    const url = new URL(BLING_API_BASE + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value === undefined) continue;
      if (Array.isArray(value)) for (const item of value) url.searchParams.append(key, String(item));
      else url.searchParams.set(key, String(value));
    }
    const send = async (accessToken: string): Promise<T> => {
      this.used = await this.limiter.take();
      const response = await fetch(url, {
        method: options.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(30_000),
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
      if (!response.ok) await throwBlingResponse(response, this.limiter, `Erro ${response.status} em ${path}`);
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    };

    const requestedToken = this.accessToken;
    try {
      return await send(requestedToken);
    } catch (error) {
      if (error instanceof BlingApiError && error.statusCode === 401 && !options.semRenovacao) {
        this.accessToken = await this.db.transaction().execute(async (trx) => {
          const row = await trx.selectFrom('integracao_bling').selectAll()
            .where('id', '=', this.auth.integrationId)
            .where('empresa_id', '=', this.auth.empresaId)
            .forUpdate().executeTakeFirstOrThrow();
          if (!row.encrypted_access_token) throw new BlingApiError(401, 'Integração desconectada');
          const latest = decryptSecret(row.encrypted_access_token, this.encryptionKey);
          if (latest !== requestedToken) return latest;
          return refreshAccessToken(trx, row, this.clientSecret, this.encryptionKey, this.limiter);
        });
        return send(this.accessToken);
      }
      throw error;
    }
  }

  /** Envelope padrão do Bling: { data: ... } */
  async data<T = unknown>(path: string, options: BlingRequestOptions = {}): Promise<T> {
    const response = await this.request<{ data?: T }>(path, options);
    return (response?.data ?? (response as T)) as T;
  }
}
