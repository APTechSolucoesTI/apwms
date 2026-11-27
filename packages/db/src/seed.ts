import { createDb } from './client.js';
import { migrate } from './migrate.js';
import { hashPassword } from './auth.js';
import './config.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL não foi configurada.');

await migrate(databaseUrl);
const db = createDb(databaseUrl);

const empresaSlug = process.env.SEED_EMPRESA_SLUG ?? 'nadel';
const empresaNome = process.env.SEED_EMPRESA_NOME ?? 'Nadel';
const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? 'admin@nadel.local').toLowerCase();
const adminSenha = process.env.SEED_ADMIN_SENHA ?? 'admin123';

const empresa = await db
  .insertInto('empresas')
  .values({ nome: empresaNome, slug: empresaSlug })
  .onConflict((oc) => oc.column('slug').doUpdateSet({ nome: empresaNome }))
  .returningAll()
  .executeTakeFirstOrThrow();

const senhaHash = await hashPassword(adminSenha);

const usuario = await db
  .insertInto('usuarios')
  .values({ nome: 'Administrador', email: adminEmail, senha_hash: senhaHash, papel: 'admin' })
  .onConflict((oc) => oc.column('email').doUpdateSet({ senha_hash: senhaHash, papel: 'admin', ativo: true }))
  .returningAll()
  .executeTakeFirstOrThrow();

await db
  .insertInto('empresa_usuarios')
  .values({ empresa_id: empresa.id, usuario_id: usuario.id, papel: 'admin' })
  .onConflict((oc) => oc.columns(['empresa_id', 'usuario_id']).doUpdateSet({ papel: 'admin' }))
  .execute();

console.info(`Empresa "${empresa.nome}" pronta.`);
console.info(`Administrador: ${adminEmail} / ${adminSenha}`);
await db.destroy();
