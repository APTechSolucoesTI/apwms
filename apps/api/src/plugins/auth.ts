import { createHash, randomBytes } from 'node:crypto';
import type { Kysely } from 'kysely';
import type { DB } from '@wms/db';
import type { RequestContext } from '../authz/context.js';

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const sessionRoom = (sessionHash: string) => `sessao:${sessionHash}`;

export function contextForToken(
  db: Kysely<DB>,
  token: string,
  ip: string,
  requestId: string,
): Promise<RequestContext | null> {
  return contextForSessionHash(db, hashToken(token), ip, requestId);
}

export async function contextForSessionHash(
  db: Kysely<DB>,
  sessionHash: string,
  ip: string,
  requestId: string,
): Promise<RequestContext | null> {
  const session = await db
    .selectFrom('sessoes')
    .innerJoin('usuarios', 'usuarios.id', 'sessoes.usuario_id')
    .innerJoin('empresas', 'empresas.id', 'sessoes.empresa_id')
    .innerJoin('empresa_usuarios', (join) => join
      .onRef('empresa_usuarios.usuario_id', '=', 'sessoes.usuario_id')
      .onRef('empresa_usuarios.empresa_id', '=', 'sessoes.empresa_id'))
    .select(['empresa_usuarios.usuario_id', 'empresa_usuarios.papel', 'empresa_usuarios.empresa_id'])
    .where('usuarios.ativo', '=', true)
    .where('empresas.ativo', '=', true)
    .where('sessoes.token_hash', '=', sessionHash)
    .where('sessoes.expires_at', '>', new Date())
    .executeTakeFirst();
  if (!session) return null;
  return {
    userId: session.usuario_id,
    empresaId: session.empresa_id,
    papel: session.papel,
    requestId,
    ip,
    sessionHash,
  };
}

export async function createSession(
  db: Kysely<DB>,
  usuarioId: string,
  empresaId: string,
  ttlDays: number,
): Promise<string> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + ttlDays * 86_400_000);
  await db
    .insertInto('sessoes')
    .values({ usuario_id: usuarioId, token_hash: hashToken(token), expires_at: expiresAt, empresa_id: empresaId })
    .execute();
  return token;
}
