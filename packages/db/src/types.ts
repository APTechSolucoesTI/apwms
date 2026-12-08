/**
 * Tipos do banco de dados do WMS Nadel.
 * Mantidos em paridade com as migrations em packages/db/migrations.
 * Quando o banco estiver disponível, regenerar com kysely-codegen.
 */

import type { ColumnType } from 'kysely';

/** Coluna gerada pelo banco (DEFAULT ou serial): dispensável na inserção. */
export type Generated<T> = ColumnType<T, T | undefined, T>;

/** Coluna obrigatória na inserção e na atualização. */
export type Required<T> = ColumnType<T, T, T>;

/** Coluna anulável e dispensável na inserção. */
export type Nullable<T> = ColumnType<T | null, T | null | undefined, T | null>;

/** Coluna com DEFAULT no banco: dispensável na inserção. */
export type WithDefault<T> = ColumnType<T, T | undefined, T>;

export type Json = unknown;

export interface Empresas {
  id: Generated<string>;
  nome: Required<string>;
  slug: Required<string>;
  razao_social: Nullable<string>;
  cnpj: Nullable<string>;
  logo_url: Nullable<string>;
  ativo: WithDefault<boolean>;
  criado_em: Generated<Date>;
  atualizado_em: Generated<Date>;
}

export interface Usuarios {
  id: Generated<string>;
  nome: Required<string>;
  email: Required<string>;
  senha_hash: Required<string>;
  papel: WithDefault<string>;
  ativo: WithDefault<boolean>;
  criado_em: Generated<Date>;
  atualizado_em: Generated<Date>;
}

export interface EmpresaUsuarios {
  empresa_id: Required<string>;
  usuario_id: Required<string>;
  papel: WithDefault<string>;
  criado_em: Generated<Date>;
}

export interface Sessoes {
  id: Generated<string>;
  usuario_id: Required<string>;
  token_hash: Required<string>;
  expires_at: Required<Date>;
  criado_em: Generated<Date>;
  empresa_id: Nullable<string>;
}

export interface Depositos {
  id: Generated<string>;
  empresa_id: Required<string>;
  /** Conexão Bling de origem (multi-unidade). */
  integracao_id: Nullable<string>;
  descricao: Required<string>;
  padrao: WithDefault<boolean>;
  ativo: WithDefault<boolean>;
  criado_em: Generated<Date>;
}

export interface Produtos {
  id: Generated<string>;
  empresa_id: Required<string>;
  /** Conexão Bling de origem: isola o catálogo de cada unidade da Nadel. */
  integracao_id: Nullable<string>;
  /** MLBs vinculados ao produto — busca e listagem. */
  mlb_ids: WithDefault<string[]>;
  id_bling: Nullable<number>;
  excluido_bling_em: Nullable<Date>;
  id_bling_produto_pai: Nullable<number>;
  nome_variacao_bling: Nullable<string>;
  ordem_variacao_bling: Nullable<number>;
  herda_dados_pai_bling: Nullable<boolean>;
  codigo: Required<string>;
  nome: Required<string>;
  tipo: WithDefault<string>;
  situacao: WithDefault<string>;
  formato: WithDefault<string>;
  unidade: Nullable<string>;
  gtin: Nullable<string>;
  preco: Nullable<number>;
  preco_custo: Nullable<number>;
  ncm: Nullable<string>;
  categoria_id: Nullable<number>;
  imagem_url: Nullable<string>;
  descricao_curta: Nullable<string>;
  descricao_complementar: Nullable<string>;
  localizacao_bling: Nullable<string>;
  localizacao_bling_ignorada: Nullable<string>;
  localizacao_wms_assumida: WithDefault<boolean>;
  localizacao_wms: Nullable<string>;
  modo_separacao: WithDefault<string>;
  orientacao_medida: Nullable<string>;
  saldo_fisico: WithDefault<number>;
  saldo_virtual: WithDefault<number>;
  estoque_minimo: WithDefault<number>;
  estoque_maximo: WithDefault<number>;
  sincronizado_catalogo_em: Nullable<Date>;
  sincronizado_estrutura_em: Nullable<Date>;
  atualizado_em: Generated<Date>;
  criado_em: Generated<Date>;
}

export interface ProdutoComposicoes {
  id: Generated<string>;
  produto_pai_id: Required<string>;
  componente_id: Required<string>;
  quantidade: WithDefault<number>;
  tipo_estoque: WithDefault<string>;
  lancamento_estoque: WithDefault<string>;
  criado_em: Generated<Date>;
}

export interface MlbSkuMap {
  id: Generated<string>;
  empresa_id: Required<string>;
  /** Conexão Bling de origem: o mesmo MLB em unidades diferentes são SKUs distintos. */
  integracao_id: Nullable<string>;
  mlb_id: Required<string>;
  sku: Required<string>;
  produto_id: Nullable<string>;
  tipo_integracao: WithDefault<string>;
  atualizado_em: Generated<Date>;
}

export interface RemessasFull {
  id: Generated<string>;
  empresa_id: Required<string>;
  id_remessa_ml: Required<string>;
  status: WithDefault<string>;
  status_wms: WithDefault<string>;
  data_criacao: Nullable<Date>;
  data_agendamento_cd: Nullable<Date>;
  destino_cd: Nullable<string>;
  qtd_itens: WithDefault<number>;
  qtd_itens_confirmados: WithDefault<number>;
  nf_numero: Nullable<string>;
  nf_data: Nullable<Date>;
  etiquetas_baixadas_em: Nullable<Date>;
  observacao: Nullable<string>;
  zpl_original: Nullable<Buffer>;
  zpl_nome: Nullable<string>;
  zpl_hash: Nullable<string>;
  zpl_envio_externo: Nullable<string>;
  zpl_operacao: Nullable<string>;
  criado_em: Generated<Date>;
  atualizado_em: Generated<Date>;
}

export interface RemessaItens {
  id: Generated<string>;
  remessa_id: Required<string>;
  inventory_id: Nullable<string>;
  sku: Nullable<string>;
  mlb_id: Nullable<string>;
  produto_id: Nullable<string>;
  titulo: Nullable<string>;
  ean: Nullable<string>;
  codigo_etiqueta_ml: Nullable<string>;
  descricao_etiqueta_ml: Nullable<string>;
  qtd_conferida_zpl: Nullable<number>;
  qtd_solicitada: WithDefault<number>;
  qtd_confirmada: WithDefault<number>;
  qtd_coletada: WithDefault<number>;
  bin: Nullable<string>;
  status_item: WithDefault<string>;
  criado_em: Generated<Date>;
  atualizado_em: Generated<Date>;
}

export interface FullLeituras {
  item_id: Required<string>;
  operacao: Required<string>;
  entrada: Required<Json>;
  criado_em: Generated<Date>;
}

export interface ImpressorasFull {
  id: Generated<string>;
  empresa_id: Required<string>;
  nome: Required<string>;
  modo: Required<'rede' | 'windows'>;
  destino: Required<string>;
  token_hash: Required<string>;
  ativa: WithDefault<boolean>;
  padrao: WithDefault<boolean>;
  agente_visto_em: Nullable<Date>;
  criado_em: Generated<Date>;
  atualizado_em: Generated<Date>;
}

export type StatusImpressaoFull = 'pendente' | 'despachando' | 'enviado' | 'falhou' | 'indeterminado';

export interface ImpressoesFull {
  id: Generated<string>;
  empresa_id: Required<string>;
  impressora_id: Required<string>;
  remessa_id: Nullable<string>;
  reimpressao_de: Nullable<string>;
  solicitante_id: Nullable<string>;
  operacao_id: Required<string>;
  pedido_hash: Required<string>;
  recebimento_id: Nullable<string>;
  quantidade: Required<number>;
  zpl: Required<string>;
  status: WithDefault<StatusImpressaoFull>;
  criado_em: Generated<Date>;
  despachado_em: Nullable<Date>;
  finalizado_em: Nullable<Date>;
  erro: Nullable<string>;
}

export interface RemessaVolumes {
  id: Generated<string>;
  remessa_id: Required<string>;
  numero_volume: Required<string>;
  etiqueta_url: Nullable<string>;
  etiqueta_tipo: Nullable<string>;
  impresso_em: Nullable<Date>;
  criado_em: Generated<Date>;
}

export interface IntegracaoBling {
  id: Generated<string>;
  empresa_id: Required<string>;
  /** Nome da conexão: identifica a unidade (ex.: Nadel CNC, Nadel Pneumática). */
  nome: WithDefault<string>;
  client_id: Required<string>;
  encrypted_access_token: Nullable<string>;
  encrypted_refresh_token: Nullable<string>;
  encrypted_client_secret: Nullable<string>;
  escopos: Nullable<string[]>;
  empresa_bling_id: Nullable<string>;
  /** Nome da empresa no Bling, preenchido no callback. */
  empresa_bling_nome: Nullable<string>;
  carga_catalogo_desde: Nullable<Date>;
  conectado_em: Nullable<Date>;
  atualizado_em: Generated<Date>;
}

export interface IntegracaoMl {
  id: Generated<string>;
  empresa_id: Required<string>;
  /** Nome da conta ML (ex.: "Mercado Livre Nadel"). */
  nome: WithDefault<string>;
  client_id: Required<string>;
  user_id: Nullable<string>;
  encrypted_access_token: Nullable<string>;
  encrypted_refresh_token: Nullable<string>;
  encrypted_client_secret: Nullable<string>;
  escopos: Nullable<string[]>;
  conectado_em: Nullable<Date>;
  atualizado_em: Generated<Date>;
}

export interface ProdutoLocalizacoes {
  id: Generated<string>;
  bin_id: Nullable<string>;
  bling_referencia: Nullable<string>;
  quantidade_validada: WithDefault<boolean>;
  empresa_id: Required<string>;
  produto_id: Required<string>;
  integracao_id: Nullable<string>;
  deposito_id: Nullable<string>;
  localizacao: Required<string>;
  quantidade: WithDefault<number>;
  quantidade_reservada: WithDefault<number>;
  principal: WithDefault<boolean>;
  origem: WithDefault<string>;
  observacao: Nullable<string>;
  criado_em: Generated<Date>;
  atualizado_em: Generated<Date>;
}

export interface EstoqueLocais {
  id: Generated<string>;
  empresa_id: Required<string>;
  parent_id: Nullable<string>;
  nome: Required<string>;
  tipo: Required<string>;
  ativo: WithDefault<boolean>;
  criado_em: Generated<Date>;
  atualizado_em: Generated<Date>;
}

export interface EstoqueBins {
  id: Generated<string>;
  empresa_id: Required<string>;
  local_id: Required<string>;
  codigo: Required<string>;
  nome: Required<string>;
  etiqueta: Nullable<string>;
  ativo: WithDefault<boolean>;
  ordem_coleta: WithDefault<number>;
  capacidade: Nullable<number>;
  criado_em: Generated<Date>;
  atualizado_em: Generated<Date>;
}

export interface EstoqueMovimentos {
  id: Generated<string>;
  empresa_id: Required<string>;
  integracao_id: Nullable<string>;
  produto_id: Required<string>;
  localizacao_id: Nullable<string>;
  deposito_id: Nullable<string>;
  tipo: Required<string>;
  localizacao_origem: Nullable<string>;
  localizacao_destino: Nullable<string>;
  quantidade: WithDefault<number>;
  saldo_resultante: Nullable<number>;
  documento: Nullable<string>;
  observacao: Nullable<string>;
  origem: WithDefault<string>;
  origem_id: Nullable<string>;
  usuario_id: Nullable<string>;
  criado_em: Generated<Date>;
}

export interface EstoqueOperacoesColetor {
  id: Required<string>;
  empresa_id: Required<string>;
  usuario_id: Nullable<string>;
  produto_id: Required<string>;
  origem_id: Nullable<string>;
  destino_id: Required<string>;
  tipo: Required<'recebimento' | 'armazenagem' | 'movimentacao' | 'inventario'>;
  status: WithDefault<'aberta' | 'concluida' | 'cancelada'>;
  contexto: Required<Json>;
  documento: Nullable<string>;
  quantidade: Nullable<number>;
  versao_contagem: Nullable<string>;
  criado_em: Generated<Date>;
  concluido_em: Nullable<Date>;
}

export interface EstoqueLeiturasColetor {
  operacao_id: Required<string>;
  etapa: Required<number>;
  codigo: Required<string>;
  criado_em: Generated<Date>;
}

export interface ProdutoSaldos {
  id: Generated<string>;
  empresa_id: Required<string>;
  integracao_id: Nullable<string>;
  produto_id: Required<string>;
  deposito_id: Nullable<string>;
  deposito_bling_id: Nullable<number>;
  saldo_fisico: WithDefault<number>;
  saldo_virtual: WithDefault<number>;
  atualizado_em: Generated<Date>;
}

export interface ProdutoImagens {
  id: Generated<string>;
  empresa_id: Required<string>;
  produto_id: Required<string>;
  integracao_id: Nullable<string>;
  anexo_bling_id: Nullable<number>;
  url: Required<string>;
  url_armazenada: Nullable<string>;
  url_miniatura: Nullable<string>;
  ordem: WithDefault<number>;
  tipo: WithDefault<string>;
  principal: WithDefault<boolean>;
  criado_em: Generated<Date>;
}

export interface ConfigWebhook {
  id: Generated<string>;
  empresa_id: Required<string>;
  /** Conexão Bling dona do webhook (o segredo é o client_secret dela). */
  integracao_id: Nullable<string>;
  /** Conta Mercado Livre dona do webhook. */
  integracao_ml_id: Nullable<string>;
  provedor: Required<string>;
  url: Required<string>;
  segredo: Required<string>;
  ativo: WithDefault<boolean>;
  eventos: WithDefault<string[]>;
  atualizado_em: Generated<Date>;
}

export interface WebhookEvents {
  id: Generated<string>;
  empresa_id: Required<string>;
  provedor: Required<string>;
  event_id: Required<string>;
  event: Required<string>;
  date: Nullable<Date>;
  payload: WithDefault<Json>;
  integracao_id: Nullable<string>;
  encaminhado_em: Nullable<Date>;
  processado_em: Nullable<Date>;
  falhou_em: Nullable<Date>;
  tentativas: WithDefault<number>;
  erro: Nullable<string>;
  criado_em: Generated<Date>;
}

export interface SincronizacaoLog {
  id: Generated<string>;
  empresa_id: Required<string>;
  /** Conexão Bling de origem (multi-unidade). */
  integracao_id: Nullable<string>;
  provedor: Required<string>;
  tipo: Required<string>;
  status: WithDefault<string>;
  total_encontrado: WithDefault<number>;
  total_sincronizado: WithDefault<number>;
  total_erro: WithDefault<number>;
  detalhes: WithDefault<Json>;
  erro: Nullable<string>;
  iniciado_em: Generated<Date>;
  finalizado_em: Nullable<Date>;
  duracao_ms: Nullable<number>;
}

export interface Auditoria {
  id: Generated<string>;
  empresa_id: Required<string>;
  usuario_id: Nullable<string>;
  acao: Required<string>;
  entidade_tipo: Required<string>;
  entidade_id: Nullable<string>;
  metadados: WithDefault<Json>;
  ip: Nullable<string>;
  request_id: Nullable<string>;
  criado_em: Generated<Date>;
}

export interface SchemaMigrations {
  version: Required<string>;
  checksum: Required<string>;
  applied_at: Generated<Date>;
}

export interface ModelosEtiquetas {
  empresa_id: Required<string>;
  tipo: Required<'produto' | 'localizacao' | 'full'>;
  largura_mm: Required<number>;
  altura_mm: Required<number>;
  dpi: Required<203 | 300>;
  simbologia: WithDefault<'qr' | 'code128'>;
  atualizado_em: Generated<Date>;
}

export interface DB {
  modelos_etiquetas: ModelosEtiquetas;
  estoque_locais: EstoqueLocais;
  estoque_bins: EstoqueBins;
  empresas: Empresas;
  usuarios: Usuarios;
  empresa_usuarios: EmpresaUsuarios;
  sessoes: Sessoes;
  depositos: Depositos;
  produtos: Produtos;
  produto_composicoes: ProdutoComposicoes;
  produto_localizacoes: ProdutoLocalizacoes;
  produto_saldos: ProdutoSaldos;
  produto_imagens: ProdutoImagens;
  estoque_movimentos: EstoqueMovimentos;
  estoque_operacoes_coletor: EstoqueOperacoesColetor;
  estoque_leituras_coletor: EstoqueLeiturasColetor;
  mlb_sku_map: MlbSkuMap;
  remessas_full: RemessasFull;
  impressoras_full: ImpressorasFull;
  impressoes_full: ImpressoesFull;
  remessa_itens: RemessaItens;
  full_leituras: FullLeituras;
  remessa_volumes: RemessaVolumes;
  integracao_bling: IntegracaoBling;
  integracao_ml: IntegracaoMl;
  config_webhook: ConfigWebhook;
  webhook_events: WebhookEvents;
  sincronizacao_log: SincronizacaoLog;
  auditoria: Auditoria;
  schema_migrations: SchemaMigrations;
}
