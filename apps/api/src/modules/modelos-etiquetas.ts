import type { FastifyInstance } from 'fastify';
import { modeloEtiquetaSchema, modelosPadraoEtiqueta, tipoEtiquetaSchema } from '@wms/shared/schemas/etiqueta';
import { z } from 'zod';
import { requireAdmin, requireEmpresa } from '../authz/context.js';
import type { Resources } from './resources.js';

const path = '/api/etiquetas/modelos/:tipo';
const params = z.object({ tipo: tipoEtiquetaSchema });
const medidas = ['largura_mm', 'altura_mm', 'dpi', 'simbologia'] as const;

export function registerModelosEtiquetas(app: FastifyInstance, db: Resources['db']) {
  app.get(path, async (request) => {
    const { empresaId } = requireEmpresa(request.ctx);
    const { tipo } = params.parse(request.params);
    return await db.selectFrom('modelos_etiquetas').select(medidas)
      .where('empresa_id', '=', empresaId).where('tipo', '=', tipo).executeTakeFirst()
      ?? modelosPadraoEtiqueta[tipo];
  });

  app.put(path, async (request) => {
    const context = requireAdmin(request.ctx);
    const { tipo } = params.parse(request.params);
    const modelo = modeloEtiquetaSchema.parse(request.body);
    return db.transaction().execute(async (trx) => {
      const destino = await trx.insertInto('modelos_etiquetas')
        .values({ ...modelo, tipo, empresa_id: context.empresaId })
        .onConflict((conflict) => conflict.columns(['empresa_id', 'tipo'])
          .doUpdateSet({ ...modelo, atualizado_em: new Date() }))
        .returning(medidas).executeTakeFirstOrThrow();
      await trx.insertInto('auditoria').values({
        empresa_id: context.empresaId, usuario_id: context.userId,
        acao: 'etiqueta.modelo_atualizado', entidade_tipo: 'modelo_etiqueta', metadados: { tipo, ...modelo },
      }).execute();
      return destino;
    });
  });
}
