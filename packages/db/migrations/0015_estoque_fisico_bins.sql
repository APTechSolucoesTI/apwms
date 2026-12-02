CREATE TABLE estoque_locais (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  parent_id uuid,
  nome text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 100),
  tipo text NOT NULL CHECK (length(btrim(tipo)) BETWEEN 1 AND 50),
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  FOREIGN KEY (empresa_id, parent_id) REFERENCES estoque_locais(empresa_id, id) ON DELETE RESTRICT,
  CHECK (parent_id IS DISTINCT FROM id)
);

CREATE INDEX idx_estoque_locais_pai ON estoque_locais(empresa_id, parent_id);
CREATE UNIQUE INDEX idx_estoque_locais_nome
  ON estoque_locais (empresa_id, parent_id, lower(nome)) NULLS NOT DISTINCT;

CREATE TABLE estoque_bins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  local_id uuid NOT NULL,
  codigo text NOT NULL CHECK (length(btrim(codigo)) BETWEEN 1 AND 100),
  nome text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 120),
  etiqueta text CHECK (length(btrim(etiqueta)) BETWEEN 1 AND 200),
  ativo boolean NOT NULL DEFAULT true,
  ordem_coleta integer NOT NULL DEFAULT 0 CHECK (ordem_coleta >= 0),
  capacidade numeric(14,3) CHECK (capacidade >= 0),
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (empresa_id, id),
  FOREIGN KEY (empresa_id, local_id) REFERENCES estoque_locais(empresa_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX idx_estoque_bins_codigo ON estoque_bins(empresa_id, lower(codigo));
CREATE UNIQUE INDEX idx_estoque_bins_etiqueta ON estoque_bins(empresa_id, etiqueta);
CREATE INDEX idx_estoque_bins_local_ordem ON estoque_bins(empresa_id, local_id, ordem_coleta);

ALTER TABLE produto_localizacoes ADD COLUMN bin_id uuid;
ALTER TABLE produto_localizacoes ADD CONSTRAINT fk_produto_localizacoes_bin
  FOREIGN KEY (empresa_id, bin_id) REFERENCES estoque_bins(empresa_id, id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX idx_produto_localizacoes_produto_bin ON produto_localizacoes(produto_id, bin_id)
  WHERE bin_id IS NOT NULL;
CREATE INDEX idx_produto_localizacoes_bin ON produto_localizacoes(empresa_id, bin_id)
  WHERE bin_id IS NOT NULL;
