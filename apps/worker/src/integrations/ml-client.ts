import { decryptSecret, encryptSecret, type DB } from '@wms/db';
import type { Kysely } from 'kysely';

export const ML_API_BASE = 'https://api.mercadolibre.com';
export const ML_TOKEN_URL = 'https://api.mercadolibre.com/oauth/token';

export class MlApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly reason: string,
    readonly body?: unknown,
  ) {
    super(
      statusCode === 401
        ? 'Token do Mercado Livre expirou ou foi revogado. Reconecte a integração.'
        : statusCode === 403
          ? 'Permissão insuficiente no Mercado Livre. Revise as permissões do aplicativo.'
          : statusCode === 429
            ? 'Limite de requisições do Mercado Livre atingido. A operação será retomada.'
            : `O Mercado Livre respondeu ${statusCode}.`,
    );
  }
}

export type MlAuth = {
  empresaId: string;
  integrationId: string;
  accessToken: string;
  refreshToken: string | null;
  clientSecret: string;
  userId: string | null;
};

type TokenRow = {
  id: string;
  empresa_id: string;
  client_id: string;
  user_id: string | null;
  encrypted_access_token: string | null;
  encrypted_refresh_token: string | null;
  encrypted_client_secret: string | null;
  escopos: string[] | null;
  conectado_em: Date | null;
  atualizado_em: Date;
};

export async function readMlAuth(
  db: Kysely<DB>,
  empresaId: string,
  encryptionKey: string,
): Promise<MlAuth | null> {
  const row = await db
    .selectFrom('integracao_ml')
    .selectAll()
    .where('empresa_id', '=', empresaId)
    .executeTakeFirst();
  if (!row || !row.encrypted_access_token) return null;
  return {
    empresaId,
    integrationId: row.id,
    accessToken: decryptSecret(row.encrypted_access_token, encryptionKey),
    refreshToken: row.encrypted_refresh_token
      ? decryptSecret(row.encrypted_refresh_token, encryptionKey)
      : null,
    clientSecret: row.encrypted_client_secret
      ? decryptSecret(row.encrypted_client_secret, encryptionKey)
      : '',
    userId: row.user_id,
  };
}

async function refreshAccessToken(
  db: Kysely<DB>,
  row: TokenRow,
  clientSecret: string,
  encryptionKey: string,
): Promise<string> {
  if (!row.encrypted_refresh_token) throw new MlApiError(401, 'refresh_token ausente');
  const refreshToken = decryptSecret(row.encrypted_refresh_token, encryptionKey);
  const response = await fetch(ML_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: row.client_id,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }),
  });
  if (!response.ok) throw new MlApiError(response.status, 'Falha ao renovar token do Mercado Livre');
  const token = (await response.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  await db
    .updateTable('integracao_ml')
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

export class MlClient {
  constructor(
    private readonly db: Kysely<DB>,
    private readonly auth: MlAuth,
    private readonly clientSecret: string,
    private readonly encryptionKey: string,
  ) {}

  async request<T = unknown>(
    path: string,
    options: { method?: string; query?: Record<string, string | number | boolean | undefined>; body?: unknown } = {},
  ): Promise<T> {
    const url = new URL(path.startsWith('http') ? path : ML_API_BASE + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const send = async (accessToken: string) => {
      const response = await fetch(url, {
        method: options.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
      if (!response.ok) {
        const text = await response.text();
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          /* mantém o texto bruto */
        }
        throw new MlApiError(response.status, `Erro ${response.status} em ${path}`, body);
      }
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    };

    try {
      return await send(this.auth.accessToken);
    } catch (error) {
      if (error instanceof MlApiError && error.statusCode === 401) {
        const row = await this.db
          .selectFrom('integracao_ml')
          .selectAll()
          .where('id', '=', this.auth.integrationId)
          .executeTakeFirstOrThrow();
        const token = await refreshAccessToken(this.db, row, this.clientSecret, this.encryptionKey);
        return send(token);
      }
      throw error;
    }
  }

  /** Tenta rotas candidatas em ordem até uma responder sem 404. */
  async tryPaths<T = unknown>(paths: string[], query?: Record<string, string | number | boolean | undefined>): Promise<{ path: string; data: T } | null> {
    for (const path of paths) {
      try {
        const data = await this.request<T>(path, { query });
        return { path, data };
      } catch (error) {
        if (error instanceof MlApiError && error.statusCode === 404) continue;
        throw error;
      }
    }
    return null;
  }
}
