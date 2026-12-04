import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { verify } from '@node-rs/argon2';
import { hashPassword } from '@wms/db';
import { createSession, hashToken, newToken, sessionRoom } from '../plugins/auth.js';
import { requireAuth, forbidden, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';

const loginSchema = z.object({
  email: z.string().email(),
  senha: z.string().min(6),
});

export { hashPassword };

export function registerAuth(app: FastifyInstance, r: Resources) {
  const cookieOptions = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: new URL(r.env.APP_URL).protocol === 'https:',
  } as const;
  app.post('/api/auth/login', async (req, reply) => {
    const body = loginSchema.parse(req.body);
    const usuario = await r.db
      .selectFrom('usuarios')
      .select(['id', 'nome', 'email', 'senha_hash', 'ativo'])
      .where('email', '=', body.email.toLowerCase())
      .executeTakeFirst();
    if (!usuario || !usuario.ativo) throw new ApiError(401, 'invalid_credentials', 'E-mail ou senha inválidos.');
    const ok = await verify(usuario.senha_hash, body.senha);
    if (!ok) throw new ApiError(401, 'invalid_credentials', 'E-mail ou senha inválidos.');

    const vinculo = await r.db
      .selectFrom('empresa_usuarios')
      .innerJoin('empresas', 'empresas.id', 'empresa_usuarios.empresa_id')
      .select(['empresa_usuarios.empresa_id', 'empresa_usuarios.papel'])
      .where('usuario_id', '=', usuario.id)
      .where('empresas.ativo', '=', true)
      .orderBy((eb) => eb.case().when('empresas.slug', 'in', ['nadel', 'nadel-cnc']).then(0).else(1).end())
      .orderBy('empresas.nome')
      .executeTakeFirst();
    if (!vinculo) throw new ApiError(409, 'no_empresa', 'Usuário sem empresa vinculada.');

    const token = await createSession(r.db, usuario.id, vinculo.empresa_id, 30);
    reply.setCookie('wms_session', token, { ...cookieOptions, maxAge: 2_592_000 });
    return { id: usuario.id, nome: usuario.nome, email: usuario.email, papel: vinculo.papel, empresa_id: vinculo.empresa_id };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies.wms_session;
    if (token) {
      const sessionHash = req.ctx?.sessionHash ?? hashToken(token);
      await r.db.deleteFrom('sessoes').where('token_hash', '=', sessionHash).execute();
      r.io.in(sessionRoom(sessionHash)).disconnectSockets(true);
    }
    reply.clearCookie('wms_session', cookieOptions);
    return { success: true };
  });

  app.get('/api/auth/me', async (req) => {
    const c = requireAuth(req.ctx);
    const usuario = await r.db
      .selectFrom('usuarios')
      .select(['id', 'nome', 'email'])
      .where('id', '=', c.userId)
      .executeTakeFirstOrThrow();
    return { ...usuario, papel: c.papel, empresa_id: c.empresaId };
  });

  app.get('/api/auth/empresas', async (req, reply) => {
    const c = requireAuth(req.ctx);
    reply.header('Cache-Control', 'no-store');
    return r.db.selectFrom('empresa_usuarios as vinculo')
      .innerJoin('empresas as empresa', 'empresa.id', 'vinculo.empresa_id')
      .select(['empresa.id', 'empresa.nome', 'empresa.slug', 'empresa.logo_url', 'vinculo.papel'])
      .where('vinculo.usuario_id', '=', c.userId)
      .where('empresa.ativo', '=', true)
      .orderBy('empresa.nome').execute();
  });

  app.post('/api/auth/empresa', async (req, reply) => {
    const c = requireAuth(req.ctx);
    const { empresaId } = z.object({ empresaId: z.uuid() }).parse(req.body);
    const token = newToken();
    const trocada = await r.db.transaction().execute(async (trx) => {
      const vinculo = await trx.selectFrom('empresa_usuarios as vinculo')
        .innerJoin('empresas as empresa', 'empresa.id', 'vinculo.empresa_id')
        .select(['empresa.id', 'empresa.nome', 'empresa.slug', 'empresa.logo_url', 'vinculo.papel'])
        .where('vinculo.usuario_id', '=', c.userId)
        .where('vinculo.empresa_id', '=', empresaId)
        .where('empresa.ativo', '=', true).executeTakeFirst();
      if (!vinculo) throw forbidden();
      const anterior = await trx.deleteFrom('sessoes').where('token_hash', '=', c.sessionHash)
        .where('usuario_id', '=', c.userId).where('expires_at', '>', new Date())
        .returning('expires_at').executeTakeFirst();
      if (!anterior) throw new ApiError(401, 'unauthenticated', 'Atualize a página para continuar.');
      await trx.insertInto('sessoes').values({
        usuario_id: c.userId, token_hash: hashToken(token), empresa_id: empresaId, expires_at: anterior.expires_at,
      }).execute();
      return { vinculo, expiresAt: anterior.expires_at };
    });
    r.io.in(sessionRoom(c.sessionHash)).disconnectSockets(true);
    return reply.header('Cache-Control', 'no-store')
      .setCookie('wms_session', token, { ...cookieOptions, expires: trocada.expiresAt }).send(trocada.vinculo);
  });
}
