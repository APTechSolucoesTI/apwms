import { decryptSecret, encryptSecret, type DB } from '@wms/db';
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
): Promise<string> {
  if (!row.encrypted_refresh_token) throw new BlingApiError(401, 'refresh_token ausente');
  const refreshToken = decryptSecret(row.encrypted_refresh_token, encryptionKey);
  const url = new URL(BLING_TOKEN_URL);
  const params = new URLSearchParams();
  params.set('grant_type', 'refresh_token');
  params.set('refresh_token', refreshToken);
  // O Bling exige Basic Auth (client_id:client_secret) na renovação.
  const basicAuth = Buffer.from(`${row.client_id}:${clientSecret}`).toString('base64');
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: '1.0',
      Authorization: `Basic ${basicAuth}`,
    },
    body: params,
  });
  if (!response.ok) throw new BlingApiError(response.status, 'Falha ao renovar token do Bling');
  const token = (await response.json()) as BlingToken;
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

/**
 * O Bling aceita no máximo 3 requisições por segundo por token. Uma
 * sincronização de catálogo dispara milhares de chamadas seguidas, então sem
 * esse espaçador a API responde 429 e a sincronização trava. Mantemos 2
 * requisições por segundo para ficar folgado dentro do limite.
 */
const REQUISICOES_POR_SEGUNDO = 2;
const ESPERA_MINIMA_MS = 1000 / REQUISICOES_POR_SEGUNDO;
/** Tentativas extras quando a API responde 429. */
const TENTATIVAS_429 = 5;
/**
 * Tempo máximo de uma requisição. Sem isso, uma chamada que nunca responde
 * trava a sincronização inteira em "processando".
 */
const TIMEOUT_REQUISICAO_MS = 30_000;

/**
 * Orçamento diário de requisições por token.
 *
 * O cliente da Nadel usa a mesma API do Bling em outros sistemas. Uma
 * sincronização de catálogo pesada não pode consumir o limite do dia e
 * derrubar as outras integrações. Quando o orçamento acaba, o cliente para de
 * chamar a API em vez de insistir.
 */
const ORCAMENTO_DIARIO_PADRAO = 8000;

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class BlingLimiteDiarioError extends Error {
  constructor(readonly usadas: number, readonly limite: number) {
    super(
      `Orçamento diário de requisições ao Bling esgotado (${usadas}/${limite}). ` +
        `A sincronização foi interrompida para não comprometer as outras integrações que usam esta API.`,
    );
    this.name = 'BlingLimiteDiarioError';
  }
}

/**
 * Cliente HTTP do Bling com renovação automática de token, controle de taxa,
 * orçamento diário e tratamento de 429.
 */
export class BlingClient {
  /** Marca do instante da última requisição disparada. */
  private ultimaRequisicaoEm = 0;
  /** Requisições feitas desde a meia-noite (UTC) deste cliente. */
  private requisicoesHoje = 0;
  private diaContabilizado = new Date().getUTCDate();

  constructor(
    private readonly db: Kysely<DB>,
    private readonly auth: BlingAuth,
    private readonly clientSecret: string,
    private readonly encryptionKey: string,
    /** Orçamento diário de requisições. */
    private readonly orcamentoDiario: number = ORCAMENTO_DIARIO_PADRAO,
  ) {}

  /** Reseta a contagem quando vira o dia (UTC). */
  private conferirDia(): void {
    const hoje = new Date().getUTCDate();
    if (hoje !== this.diaContabilizado) {
      this.diaContabilizado = hoje;
      this.requisicoesHoje = 0;
    }
  }

  /**
   * Espera o tempo necessário para não estourar o limite de 3 req/s e
   * verifica o orçamento diário.
   */
  private async aguardarVaga(): Promise<void> {
    this.conferirDia();
    if (this.requisicoesHoje >= this.orcamentoDiario) {
      throw new BlingLimiteDiarioError(this.requisicoesHoje, this.orcamentoDiario);
    }
    const agora = Date.now();
    const decorrido = agora - this.ultimaRequisicaoEm;
    if (this.ultimaRequisicaoEm > 0 && decorrido < ESPERA_MINIMA_MS) {
      await esperar(ESPERA_MINIMA_MS - decorrido);
    }
    this.ultimaRequisicaoEm = Date.now();
    this.requisicoesHoje += 1;
  }

  /** Quantas requisições este cliente já fez hoje. */
  get requisicoesUsadas(): number {
    this.conferirDia();
    return this.requisicoesHoje;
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
      let tentativa = 0;
      for (;;) {
        await this.aguardarVaga();
        // Timeout: sem ele, uma requisição que nunca responde deixa a
        // sincronização travada em "processando" para sempre.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TIMEOUT_REQUISICAO_MS);
        let response: Response;
        try {
          response = await fetch(url, {
            method: options.method ?? 'GET',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            signal: controller.signal,
            ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          });
        } catch (error) {
          clearTimeout(timer);
          if ((error as Error).name === 'AbortError') {
            // Timeout não é 429: repetir não adianta.
            throw new BlingApiError(
              408,
              `Tempo esgotado (${TIMEOUT_REQUISICAO_MS / 1000}s) em ${path}. A requisição foi abortada.`,
            );
          }
          throw error;
        }
        clearTimeout(timer);
        if (response.ok) {
          if (response.status === 204) return undefined as T;
          return (await response.json()) as T;
        }

        const text = await response.text();
        let body: unknown = text;
        try {
          body = JSON.parse(text);
        } catch {
          /* mantém o texto bruto */
        }

        // 429: o limite por segundo estourou. Espera e tenta de novo.
        if (response.status === 429 && tentativa < TENTATIVAS_429) {
          tentativa += 1;
          const espera = Math.min(1500 * tentativa, 8000);
          await esperar(espera);
          continue;
        }
        throw new BlingApiError(response.status, `Erro ${response.status} em ${path}`, body);
      }
    };

    try {
      return await send(this.auth.accessToken);
    } catch (error) {
      if (error instanceof BlingApiError && error.statusCode === 401 && !options.semRenovacao) {
        const row = await this.db
          .selectFrom('integracao_bling')
          .selectAll()
          .where('id', '=', this.auth.integrationId)
          .executeTakeFirstOrThrow();
        const token = await refreshAccessToken(this.db, row, this.clientSecret, this.encryptionKey);
        return send(token);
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
