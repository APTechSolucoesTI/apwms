import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { verify } from '@node-rs/argon2';
import { hashPassword } from '@wms/db';
import { createSession } from '../plugins/auth.js';
import { requireAuth, ApiError } from '../authz/context.js';
import type { Resources } from './resources.js';

const loginSchema = z.object({
  email: z.string().email(),
  senha: z.string().min(6),
});

export { hashPassword };

export function registerAuth(app: FastifyInstance, r: Resources) {
  app.post('/api/auth/login', async (req, reply) => {
    const body = loginSchema.parse(req.body);
    const usuario = await r.db
      .selectFrom('usuarios')
      .select(['id', 'nome', 'email', 'senha_hash', 'papel', 'ativo'])
      .where('email', '=', body.email.toLowerCase())
      .executeTakeFirst();
    if (!usuario || !usuario.ativo) throw new ApiError(401, 'invalid_credentials', 'E-mail ou senha inválidos.');
    const ok = await verify(usuario.senha_hash, body.senha);
    if (!ok) throw new ApiError(401, 'invalid_credentials', 'E-mail ou senha inválidos.');

    const vinculo = await r.db
      .selectFrom('empresa_usuarios')
      .select('empresa_id')
      .where('usuario_id', '=', usuario.id)
      .executeTakeFirst();
    const empresaId = vinculo?.empresa_id ?? null;
    if (!empresaId) throw new ApiError(409, 'no_empresa', 'Usuário sem empresa vinculada.');

    const token = await createSession(r.db, usuario.id, empresaId, 30);
    reply.header('Set-Cookie', `wms_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
    return { id: usuario.id, nome: usuario.nome, email: usuario.email, papel: usuario.papel, empresa_id: empresaId };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    reply.header('Set-Cookie', 'wms_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return { success: true };
  });

  app.get('/api/auth/me', async (req) => {
    const c = requireAuth(req.ctx);
    const usuario = await r.db
      .selectFrom('usuarios')
      .select(['id', 'nome', 'email', 'papel'])
      .where('id', '=', c.userId)
      .executeTakeFirstOrThrow();
    return { ...usuario, empresa_id: c.empresaId };
  });
}
