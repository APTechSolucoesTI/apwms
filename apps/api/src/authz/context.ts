export type RequestContext = {
  userId: string;
  empresaId: string | null;
  papel: string | null;
  requestId: string;
  ip: string;
  sessionHash: string;
};

declare module 'fastify' {
  interface FastifyRequest {
    ctx: RequestContext | null;
  }
}

export class ApiError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message);
  }
}

export const notFound = () => new ApiError(404, 'not_found', 'Recurso não encontrado.');
export const conflict = (message: string) => new ApiError(409, 'conflict', message);
export const forbidden = () => new ApiError(403, 'forbidden', 'Você não tem permissão para esta ação.');

export function verificarEmpresaDaPagina(ctx: RequestContext | null, empresaEsperada: string | string[] | undefined) {
  if (ctx && empresaEsperada !== undefined && empresaEsperada !== ctx.empresaId) {
    throw new ApiError(409, 'empresa_alterada', 'A empresa da sessão mudou. Atualize a página para continuar.');
  }
}

export function requireAuth(ctx: RequestContext | null): RequestContext {
  if (!ctx) throw new ApiError(401, 'unauthenticated', 'Entre na sua conta para continuar.');
  return ctx;
}

export function requireEmpresa(ctx: RequestContext | null): RequestContext & { empresaId: string } {
  const c = requireAuth(ctx);
  if (!c.empresaId) throw new ApiError(409, 'no_empresa', 'Selecione uma empresa.');
  return c as RequestContext & { empresaId: string };
}

export function requireAdmin(ctx: RequestContext | null): RequestContext & { empresaId: string } {
  const c = requireEmpresa(ctx);
  if (c.papel !== 'admin') throw forbidden();
  return c as RequestContext & { empresaId: string };
}
