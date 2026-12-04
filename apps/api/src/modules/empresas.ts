import type { FastifyInstance } from 'fastify';
import type { Kysely, Transaction } from 'kysely';
import { z } from 'zod';
import { hashPassword, type DB } from '@wms/db';
import { EMPRESA_PAPEIS } from '@wms/shared';
import { ApiError, conflict, notFound, requireAdmin, type RequestContext } from '../authz/context.js';
import { sessionRoom } from '../plugins/auth.js';
import type { Resources } from './resources.js';

const dadosEmpresa = z.object({
  nome: z.string().trim().min(2).max(120),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80),
  razao_social: z.string().trim().min(2).max(160).nullable(),
  cnpj: z.string().regex(/^\d{14}$/).nullable(),
  logo_url: z.url({ protocol: /^https$/ }).max(500).nullable(),
});
const perfil = z.enum(EMPRESA_PAPEIS);
const empresaParams = z.object({ id: z.uuid() });
const usuarioParams = empresaParams.extend({ usuarioId: z.uuid() });
const dadosVinculo = z.object({
  email: z.email().transform((email) => email.toLowerCase()),
  papel: perfil,
  nome: z.string().trim().min(2).max(120).optional(),
  senha: z.string().min(12).max(128).optional(),
});

async function empresaAdministrada(db: Kysely<DB>, usuarioId: string, empresaId: string) {
  const vinculo = await db.selectFrom('empresa_usuarios').select('empresa_id')
    .where('empresa_id', '=', empresaId).where('usuario_id', '=', usuarioId)
    .where('papel', '=', 'admin').executeTakeFirst();
  if (!vinculo) throw notFound();
}

async function empresaAdministradaParaEdicao(trx: Transaction<DB>, usuarioId: string, empresaId: string) {
  await trx.selectFrom('empresas').select('id').where('id', '=', empresaId).forUpdate().executeTakeFirst();
  await empresaAdministrada(trx, usuarioId, empresaId);
}

async function registrarAuditoria(db: Kysely<DB>, ctx: RequestContext, empresaId: string, tipo: string, acao: string, id: string, metadados: object = {}) {
  await db.insertInto('auditoria').values({
    empresa_id: empresaId, usuario_id: ctx.userId, acao, entidade_tipo: tipo, entidade_id: id,
    metadados, ip: ctx.ip, request_id: ctx.requestId,
  }).execute();
}

export function registerEmpresas(app: FastifyInstance, r: Resources) {
  app.get('/api/empresas', async (req, reply) => {
    const ctx = requireAdmin(req.ctx);
    reply.header('Cache-Control', 'no-store');
    return r.db.selectFrom('empresas as empresa')
      .innerJoin('empresa_usuarios as vinculo', 'vinculo.empresa_id', 'empresa.id')
      .selectAll('empresa').where('vinculo.usuario_id', '=', ctx.userId)
      .where('vinculo.papel', '=', 'admin').orderBy('empresa.nome').execute();
  });

  app.post('/api/empresas', async (req, reply) => {
    const ctx = requireAdmin(req.ctx);
    const valores = dadosEmpresa.parse(req.body);
    const empresa = await r.db.transaction().execute(async (trx) => {
      const criada = await trx.insertInto('empresas').values(valores)
        .onConflict((oc) => oc.column('slug').doNothing()).returningAll().executeTakeFirst();
      if (!criada) throw conflict('Já existe uma empresa com essa identificação.');
      await trx.insertInto('empresa_usuarios').values({ empresa_id: criada.id, usuario_id: ctx.userId, papel: 'admin' }).execute();
      await registrarAuditoria(trx, ctx, criada.id, 'empresa', 'empresa.criada', criada.id);
      return criada;
    });
    return reply.code(201).send(empresa);
  });

  app.patch('/api/empresas/:id', async (req) => {
    const ctx = requireAdmin(req.ctx);
    const { id } = empresaParams.parse(req.params);
    const valores = dadosEmpresa.omit({ slug: true }).extend({ ativo: z.boolean() }).parse(req.body);
    const empresa = await r.db.transaction().execute(async (trx) => {
      await empresaAdministradaParaEdicao(trx, ctx.userId, id);
      if (id === ctx.empresaId && !valores.ativo) {
        throw conflict('Selecione outra empresa para desativar a empresa atual.');
      }
      const alterada = await trx.updateTable('empresas').set({ ...valores, atualizado_em: new Date() })
        .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
      if (!valores.ativo) await trx.deleteFrom('sessoes').where('empresa_id', '=', id).execute();
      await registrarAuditoria(trx, ctx, id, 'empresa', 'empresa.atualizada', id, { ativo: alterada.ativo });
      return alterada;
    });
    if (!empresa.ativo) r.io.in(`empresa:${id}`).disconnectSockets(true);
    return empresa;
  });

  app.get('/api/empresas/:id/usuarios', async (req, reply) => {
    const ctx = requireAdmin(req.ctx);
    const { id } = empresaParams.parse(req.params);
    await empresaAdministrada(r.db, ctx.userId, id);
    reply.header('Cache-Control', 'no-store');
    return r.db.selectFrom('empresa_usuarios as vinculo')
      .innerJoin('usuarios as usuario', 'usuario.id', 'vinculo.usuario_id')
      .select(['usuario.id', 'usuario.nome', 'usuario.email', 'usuario.ativo', 'vinculo.papel'])
      .where('vinculo.empresa_id', '=', id).orderBy('usuario.nome').execute();
  });

  app.post('/api/empresas/:id/usuarios', async (req, reply) => {
    const ctx = requireAdmin(req.ctx);
    const { id } = empresaParams.parse(req.params);
    const { email, papel, nome, senha } = dadosVinculo.parse(req.body);
    await empresaAdministrada(r.db, ctx.userId, id);
    const usuarioId = await r.db.transaction().execute(async (trx) => {
      await empresaAdministradaParaEdicao(trx, ctx.userId, id);
      let usuario = await trx.selectFrom('usuarios').select('id').where('email', '=', email).executeTakeFirst();
      if (!usuario) {
        if (!nome || !senha) throw new ApiError(422, 'dados_usuario_novo', 'Informe nome e senha inicial de uma conta nova.');
        const senha_hash = await hashPassword(senha);
        usuario = await trx.insertInto('usuarios').values({ nome, email, senha_hash })
          .onConflict((oc) => oc.column('email').doNothing()).returning('id').executeTakeFirst()
          ?? await trx.selectFrom('usuarios').select('id').where('email', '=', email).executeTakeFirstOrThrow();
      }
      const vinculo = await trx.insertInto('empresa_usuarios').values({ empresa_id: id, usuario_id: usuario.id, papel })
        .onConflict((oc) => oc.columns(['empresa_id', 'usuario_id']).doNothing()).returning('usuario_id').executeTakeFirst();
      if (!vinculo) throw conflict('Esta pessoa já possui acesso. Altere seu perfil na lista de usuários.');
      await registrarAuditoria(trx, ctx, id, 'usuario', 'empresa.usuario_vinculado', usuario.id, { papel });
      return usuario.id;
    });
    return reply.code(201).send({ id: usuarioId });
  });

  app.patch('/api/empresas/:id/usuarios/:usuarioId', async (req) => {
    const ctx = requireAdmin(req.ctx);
    const { id, usuarioId } = usuarioParams.parse(req.params);
    const { papel } = z.object({ papel: perfil }).parse(req.body);
    await r.db.transaction().execute(async (trx) => {
      await empresaAdministradaParaEdicao(trx, ctx.userId, id);
      if (ctx.userId === usuarioId) throw conflict('Outro administrador deve alterar o seu perfil.');
      const alterado = await trx.updateTable('empresa_usuarios').set({ papel })
        .where('empresa_id', '=', id).where('usuario_id', '=', usuarioId).returning('usuario_id').executeTakeFirst();
      if (!alterado) throw notFound();
      await registrarAuditoria(trx, ctx, id, 'usuario', 'empresa.usuario_perfil', usuarioId, { papel });
    });
    return { ok: true };
  });

  app.delete('/api/empresas/:id/usuarios/:usuarioId', async (req) => {
    const ctx = requireAdmin(req.ctx);
    const { id, usuarioId } = usuarioParams.parse(req.params);
    const sessoes = await r.db.transaction().execute(async (trx) => {
      await empresaAdministradaParaEdicao(trx, ctx.userId, id);
      if (ctx.userId === usuarioId) throw conflict('Outro administrador deve revogar seu acesso.');
      const removido = await trx.deleteFrom('empresa_usuarios').where('empresa_id', '=', id)
        .where('usuario_id', '=', usuarioId).returning('usuario_id').executeTakeFirst();
      if (!removido) throw notFound();
      await registrarAuditoria(trx, ctx, id, 'usuario', 'empresa.usuario_desvinculado', usuarioId);
      return trx.deleteFrom('sessoes').where('empresa_id', '=', id)
        .where('usuario_id', '=', usuarioId).returning('token_hash').execute();
    });
    for (const sessao of sessoes) r.io.in(sessionRoom(sessao.token_hash)).disconnectSockets(true);
    return { ok: true };
  });
}
