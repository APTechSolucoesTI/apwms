CREATE TABLE depositos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  descricao text NOT NULL,
  padrao boolean NOT NULL DEFAULT false,
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE produtos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  id_bling integer,
  codigo text NOT NULL,
  nome text NOT NULL,
  tipo text NOT NULL DEFAULT 'P',
  situacao text NOT NULL DEFAULT 'A',
  formato text NOT NULL DEFAULT 'S',
  unidade text,
  gtin text,
  preco numeric,
  preco_custo numeric,
  ncm text,
  categoria_id integer,
  imagem_url text,
  descricao_curta text,
  descricao_complementar text,
  localizacao_wms text,
  modo_separacao text NOT NULL DEFAULT 'unidade',
  orientacao_medida text,
  saldo_fisico numeric DEFAULT 0,
  saldo_virtual numeric DEFAULT 0,
  estoque_minimo numeric DEFAULT 0,
  estoque_maximo numeric DEFAULT 0,
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_produtos_codigo ON produtos(codigo);
CREATE INDEX idx_produtos_id_bling ON produtos(id_bling);
CREATE INDEX idx_produtos_formato ON produtos(formato);
CREATE INDEX idx_produtos_modo ON produtos(modo_separacao);

COMMENT ON COLUMN produtos.modo_separacao IS
  'unidade: pega o item na bin | kit: apita e confere componente a componente | medida: quantidade livre (ex.: mangueira por metros).';
COMMENT ON COLUMN produtos.orientacao_medida IS
  'Instrução exibida no coletor para produtos vendidos por medida.';

CREATE TABLE produto_composicoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  produto_pai_id uuid NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
  componente_id uuid NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
  quantidade numeric NOT NULL DEFAULT 1,
  tipo_estoque text DEFAULT 'F',
  lancamento_estoque text DEFAULT 'A',
  criado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (produto_pai_id, componente_id)
);

CREATE INDEX idx_produto_composicoes_pai ON produto_composicoes(produto_pai_id);

CREATE TABLE mlb_sku_map (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  mlb_id text NOT NULL,
  sku text NOT NULL,
  produto_id uuid REFERENCES produtos(id) ON DELETE SET NULL,
  tipo_integracao text NOT NULL DEFAULT 'MercadoLivre',
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (mlb_id, sku)
);

CREATE INDEX idx_mlb_sku_map_mlb ON mlb_sku_map(mlb_id);
CREATE INDEX idx_mlb_sku_map_sku ON mlb_sku_map(sku);

CREATE TABLE remessas_full (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  id_remessa_ml text NOT NULL,
  status text NOT NULL DEFAULT 'rascunho',
  status_wms text NOT NULL DEFAULT 'rascunho',
  data_criacao timestamptz,
  data_agendamento_cd timestamptz,
  destino_cd text,
  qtd_itens integer DEFAULT 0,
  qtd_itens_confirmados integer DEFAULT 0,
  nf_numero text,
  nf_data timestamptz,
  etiquetas_baixadas_em timestamptz,
  observacao text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id_remessa_ml)
);

CREATE INDEX idx_remessas_full_status ON remessas_full(status_wms);
CREATE INDEX idx_remessas_full_id_ml ON remessas_full(id_remessa_ml);

CREATE TABLE remessa_itens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  remessa_id uuid NOT NULL REFERENCES remessas_full(id) ON DELETE CASCADE,
  inventory_id text,
  sku text,
  mlb_id text,
  produto_id uuid REFERENCES produtos(id) ON DELETE SET NULL,
  titulo text,
  ean text,
  qtd_solicitada numeric NOT NULL DEFAULT 0,
  qtd_confirmada numeric NOT NULL DEFAULT 0,
  qtd_coletada numeric NOT NULL DEFAULT 0,
  bin text,
  status_item text NOT NULL DEFAULT 'pendente',
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_remessa_itens_remessa ON remessa_itens(remessa_id);
CREATE INDEX idx_remessa_itens_sku ON remessa_itens(sku);
CREATE INDEX idx_remessa_itens_mlb ON remessa_itens(mlb_id);

CREATE TABLE remessa_volumes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  remessa_id uuid NOT NULL REFERENCES remessas_full(id) ON DELETE CASCADE,
  numero_volume text NOT NULL,
  etiqueta_url text,
  etiqueta_tipo text,
  impresso_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_remessa_volumes_remessa ON remessa_volumes(remessa_id);

CREATE TABLE integracao_bling (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  client_id text NOT NULL,
  encrypted_access_token text,
  encrypted_refresh_token text,
  escopos text[],
  empresa_bling_id text,
  conectado_em timestamptz,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE integracao_ml (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  client_id text NOT NULL,
  user_id text,
  encrypted_access_token text,
  encrypted_refresh_token text,
  escopos text[],
  conectado_em timestamptz,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE config_webhook (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  provedor text NOT NULL,
  url text NOT NULL,
  segredo text NOT NULL,
  ativo boolean NOT NULL DEFAULT true,
  eventos text[] NOT NULL DEFAULT '{}',
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  provedor text NOT NULL,
  event_id text NOT NULL,
  event text NOT NULL,
  date timestamptz,
  payload jsonb NOT NULL DEFAULT '{}',
  processado_em timestamptz,
  tentativas integer NOT NULL DEFAULT 0,
  erro text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provedor, event_id)
);

CREATE INDEX idx_webhook_events_event_id ON webhook_events(event_id);

CREATE TABLE auditoria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  usuario_id uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  acao text NOT NULL,
  entidade_tipo text NOT NULL,
  entidade_id uuid,
  metadados jsonb NOT NULL DEFAULT '{}',
  ip text,
  request_id text,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_auditoria_acao ON auditoria(acao);
CREATE INDEX idx_auditoria_criado_em ON auditoria(criado_em);

COMMENT ON TABLE produtos IS 'Catálogo espelhado do Bling. localizacao_wms é a localização forte do WMS.';
COMMENT ON TABLE produto_composicoes IS 'Estrutura de kits/composições (produto pai e componentes).';
COMMENT ON TABLE mlb_sku_map IS 'Mapeamento MLB do Mercado Livre ↔ SKU do Bling.';
COMMENT ON TABLE remessas_full IS 'Remessas/envio inbound Full do Mercado Livre.';
COMMENT ON TABLE remessa_itens IS 'Itens de cada remessa Full.';
COMMENT ON TABLE remessa_volumes IS 'Volumes/caixas master de cada remessa.';
COMMENT ON TABLE webhook_events IS 'Eventos de webhook recebidos (idempotência por event_id).';
COMMENT ON TABLE auditoria IS 'Log de ações no WMS (sem segredos/tokens).';
