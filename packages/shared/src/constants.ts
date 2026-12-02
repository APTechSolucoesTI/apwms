export const QUEUE_NAMES = [
  'wms-sync-bling',
  'wms-sync-ml',
  'wms-webhook-bling',
  'wms-webhook-ml',
  'wms-cache-imagens-bling',
  'wms-imprimir-etiquetas',
  'wms-separacao',
  'baixa-estoque',
] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

export const QUEUE_LABELS: Record<QueueName, string> = {
  'wms-sync-bling': 'Sincronizar Bling',
  'wms-sync-ml': 'Sincronizar Mercado Livre',
  'wms-webhook-bling': 'Webhook Bling',
  'wms-webhook-ml': 'Webhook Mercado Livre',
  'wms-cache-imagens-bling': 'Armazenar fotos do Bling',
  'wms-imprimir-etiquetas': 'Imprimir etiquetas',
  'wms-separacao': 'Separação Full',
  'baixa-estoque': 'Baixa de estoque (Bling)',
} as const;

// Redis Pub/Sub não isola bancos lógicos; o canal inclui o banco da conexão.
// API e worker precisam do mesmo prefixo para o Socket.IO receber os eventos.
export const socketRedisKey = (redisUrl: string): string =>
  'wms:socket:' + (redisUrl.match(/\/(\d+)(?:[?#]|$)/)?.[1] ?? '0');

export const PAGE_SIZES = [10, 20, 30, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export const PRODUTO_FORMATOS = ['S', 'V', 'E'] as const;
export type ProdutoFormato = (typeof PRODUTO_FORMATOS)[number];

export const PRODUTO_TIPOS = ['P', 'S', 'N'] as const;
export type ProdutoTipo = (typeof PRODUTO_TIPOS)[number];

export const PRODUTO_SITUACOES = ['A', 'I'] as const;
export type ProdutoSituacao = (typeof PRODUTO_SITUACOES)[number];

export const REMessa_STATUS_WMS = [
  'rascunho',
  'separando',
  'conferido',
  'nf_emitida',
  'enviado',
  'concluido',
] as const;
export type RemessaStatusWms = (typeof REMessa_STATUS_WMS)[number];

export const STATUS_ITEM = ['pendente', 'coletado', 'erro', 'conferido'] as const;
export type StatusItem = (typeof STATUS_ITEM)[number];

export const OPERACAO_ESTOQUE = ['B', 'E', 'S'] as const;
export type OperacaoEstoque = (typeof OPERACAO_ESTOQUE)[number];

export const LANCAMENTO_ESTOQUE = ['A', 'M', 'P'] as const;
export type LancamentoEstoque = (typeof LANCAMENTO_ESTOQUE)[number];

export const TIPO_ESTOQUE = ['F', 'V'] as const;
export type TipoEstoque = (typeof TIPO_ESTOQUE)[number];

/**
 * Como o coletor trata o produto na separação:
 * - unidade: pega o item na bin e confirma a quantidade;
 * - kit: apita a caixa do kit e exige conferir cada componente;
 * - medida: quantidade livre (ex.: mangueira por metros) com justificativa.
 */
export const MODOS_SEPARACAO = ['unidade', 'kit', 'medida'] as const;
export type ModoSeparacao = (typeof MODOS_SEPARACAO)[number];

export const MODO_SEPARACAO_LABELS: Record<ModoSeparacao, string> = {
  unidade: 'Unidade',
  kit: 'Kit (composição)',
  medida: 'Por medida',
};

export const MODO_SEPARACAO_DESCRICOES: Record<ModoSeparacao, string> = {
  unidade: 'Pega o item na bin e confirma a quantidade.',
  kit: 'Apita a caixa do kit e confere cada componente um a um.',
  medida: 'Informa a metragem necessária e o motivo (ex.: mangueira cortada).',
};
