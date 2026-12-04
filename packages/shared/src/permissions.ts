export const WMS_PERMISSIONS = [
  { key: 'wms.produtos.view', group: 'Produtos', label: 'Visualizar produtos' },
  { key: 'wms.produtos.manage', group: 'Produtos', label: 'Gerenciar produtos', parent: 'wms.produtos.view' },
  { key: 'wms.full.view', group: 'Full', label: 'Visualizar remessas Full' },
  { key: 'wms.full.manage', group: 'Full', label: 'Gerenciar separação Full', parent: 'wms.full.view' },
  { key: 'wms.config.view', group: 'Configurações', label: 'Visualizar configurações' },
  { key: 'wms.config.manage', group: 'Configurações', label: 'Gerenciar integrações e webhooks', parent: 'wms.config.view' },
] as const;

export type WmsPermission = (typeof WMS_PERMISSIONS)[number]['key'];

export const EMPRESA_PAPEIS = ['admin', 'operador', 'financeiro', 'expedicao'] as const;

export const PAPEL_LABELS: Record<string, string> = {
  admin: 'Administrador',
  operador: 'Operador',
  financeiro: 'Financeiro',
  expedicao: 'Expedição',
} as const;

export function hasPermission(permissions: string[] | undefined | null, permission: WmsPermission): boolean {
  return !!permissions?.includes(permission);
}
