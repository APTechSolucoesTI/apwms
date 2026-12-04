ALTER TABLE remessas_full
  ADD COLUMN zpl_original bytea,
  ADD COLUMN zpl_nome text,
  ADD COLUMN zpl_hash text,
  ADD COLUMN zpl_envio_externo text,
  ADD COLUMN zpl_operacao uuid;

CREATE UNIQUE INDEX idx_full_operacao ON remessas_full (empresa_id, zpl_operacao)
  WHERE zpl_operacao IS NOT NULL;
CREATE INDEX idx_full_zpl_hash ON remessas_full (empresa_id, zpl_hash)
  WHERE zpl_hash IS NOT NULL;
CREATE INDEX idx_full_zpl_envio ON remessas_full (empresa_id, zpl_envio_externo)
  WHERE zpl_envio_externo IS NOT NULL;
CREATE INDEX idx_produtos_empresa_sku_normalizado ON produtos (empresa_id, upper(btrim(codigo)));

ALTER TABLE remessa_itens ADD COLUMN codigo_etiqueta_ml text, ADD COLUMN descricao_etiqueta_ml text,
  ADD COLUMN qtd_conferida_zpl numeric CHECK (qtd_conferida_zpl >= 0 AND qtd_conferida_zpl <= qtd_coletada);

CREATE TABLE full_leituras (
  item_id uuid NOT NULL REFERENCES remessa_itens(id) ON DELETE CASCADE,
  operacao uuid NOT NULL,
  entrada jsonb NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, operacao)
);
