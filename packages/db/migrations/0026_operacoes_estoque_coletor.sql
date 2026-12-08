ALTER TABLE produtos ADD CONSTRAINT produtos_empresa_id_id_uniq UNIQUE (empresa_id, id);

CREATE TABLE estoque_operacoes_coletor (
  id uuid PRIMARY KEY,
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  usuario_id uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  produto_id uuid NOT NULL,
  origem_id uuid,
  destino_id uuid NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('recebimento', 'armazenagem', 'movimentacao', 'inventario')),
  status text NOT NULL DEFAULT 'aberta' CHECK (status IN ('aberta', 'concluida', 'cancelada')),
  contexto jsonb NOT NULL,
  documento text CHECK (length(documento) BETWEEN 1 AND 120),
  quantidade numeric(14,3) CHECK (quantidade >= 0),
  versao_contagem text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  concluido_em timestamptz,
  FOREIGN KEY (empresa_id, produto_id) REFERENCES produtos(empresa_id, id),
  FOREIGN KEY (empresa_id, origem_id) REFERENCES estoque_bins(empresa_id, id),
  FOREIGN KEY (empresa_id, destino_id) REFERENCES estoque_bins(empresa_id, id),
  CHECK ((tipo IN ('armazenagem', 'movimentacao')) = (origem_id IS NOT NULL)),
  CHECK (origem_id IS DISTINCT FROM destino_id),
  CHECK ((status = 'concluida') = (concluido_em IS NOT NULL AND quantidade IS NOT NULL)),
  CHECK (tipo = 'inventario' OR quantidade > 0)
);

CREATE INDEX estoque_operacoes_coletor_usuario_data ON estoque_operacoes_coletor (empresa_id, usuario_id, criado_em DESC);
CREATE INDEX produtos_coletor_codigo ON produtos (empresa_id, lower(btrim(codigo))) WHERE situacao = 'A' AND excluido_bling_em IS NULL;
CREATE INDEX produtos_coletor_gtin ON produtos (empresa_id, lower(btrim(gtin))) WHERE situacao = 'A' AND excluido_bling_em IS NULL;

CREATE TABLE estoque_leituras_coletor (
  operacao_id uuid NOT NULL REFERENCES estoque_operacoes_coletor(id) ON DELETE CASCADE,
  etapa smallint NOT NULL CHECK (etapa BETWEEN 0 AND 2),
  codigo text NOT NULL CHECK (length(btrim(codigo)) BETWEEN 1 AND 200),
  criado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (operacao_id, etapa)
);

-- A API autoriza o operador e a empresa. Apenas o papel proprietário do
-- serviço PostgreSQL pode acessar estas tabelas diretamente.
ALTER TABLE estoque_operacoes_coletor ENABLE ROW LEVEL SECURITY;
ALTER TABLE estoque_leituras_coletor ENABLE ROW LEVEL SECURITY;
