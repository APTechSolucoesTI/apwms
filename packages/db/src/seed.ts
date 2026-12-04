import { createDb } from './client.js';
import { migrate } from './migrate.js';
import { hashPassword } from './auth.js';
import './config.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL não foi configurada.');

const production = process.env.NODE_ENV === 'production';
const empresaSlug = process.env.SEED_EMPRESA_SLUG ?? 'nadel';
const empresaNome = process.env.SEED_EMPRESA_NOME ?? 'Nadel CNC';
const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? 'admin@nadel.local').toLowerCase();
const adminSenha = process.env.SEED_ADMIN_SENHA ?? (production ? '' : 'admin123');
if (production && adminSenha.length < 16) {
  throw new Error('SEED_ADMIN_SENHA deve ter pelo menos 16 caracteres em produção.');
}

await migrate(databaseUrl);
console.info('Migrations aplicadas.');
const db = createDb(databaseUrl);
try {
  const senhaHash = await hashPassword(adminSenha);
  await db.transaction().execute(async (trx) => {
    const cncLegada = empresaSlug === 'nadel'
      ? await trx.selectFrom('empresas').select('id').where('nome', '=', 'Nadel CNC')
          .orderBy((eb) => eb.case().when('slug', '=', 'nadel').then(0).else(1).end())
          .orderBy('id').executeTakeFirst()
      : undefined;
    const empresa = cncLegada ?? await trx
      .insertInto('empresas')
      .values({ nome: empresaNome, slug: empresaSlug })
      .onConflict((oc) => production
        ? oc.column('slug').doNothing()
        : oc.column('slug').doUpdateSet({ nome: empresaNome }))
      .returning('id')
      .executeTakeFirst()
      ?? await trx.selectFrom('empresas').select('id').where('slug', '=', empresaSlug).executeTakeFirstOrThrow();

    const usuario = await trx
      .insertInto('usuarios')
      .values({ nome: 'Administrador', email: adminEmail, senha_hash: senhaHash, papel: 'admin' })
      .onConflict((oc) => production
        ? oc.column('email').doNothing()
        : oc.column('email').doUpdateSet({ senha_hash: senhaHash, papel: 'admin', ativo: true }))
      .returning('id')
      .executeTakeFirst();

    if (usuario) {
      const idsAdministrados = empresaSlug === 'nadel'
        ? await trx.selectFrom('empresas').select('id')
            .where((eb) => eb.or([eb('id', '=', empresa.id), eb('slug', 'in', ['nd-pneumatica', 'nadel-ferramentas'])]))
            .execute()
        : [empresa];
      await trx
        .insertInto('empresa_usuarios')
        .values(idsAdministrados.map(({ id }) => ({ empresa_id: id, usuario_id: usuario.id, papel: 'admin' })))
        .onConflict((oc) => oc.columns(['empresa_id', 'usuario_id']).doUpdateSet({ papel: 'admin' }))
        .execute();
    }
  });
  console.info('Seed do administrador concluído.');
} finally {
  await db.destroy();
}
