import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from './types.js';

export { sql } from 'kysely';

// O driver pg converte bigint (OID 20) em string por padrão, para não perder
// precisão. Os IDs do Bling têm 11 dígitos (ex.: 16062216471), que cabem folgadamente
// em Number.MAX_SAFE_INTEGER, então devolvemos number — assim os valores trafegam
// como number no TypeScript, no Kysely e no JSON enviado de volta ao Bling.
pg.types.setTypeParser(20, (value: string) => Number.parseInt(value, 10));

export function createDb(databaseUrl: string): Kysely<DB> {
  return new Kysely<DB>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: databaseUrl, max: 10 }) }),
  });
}
