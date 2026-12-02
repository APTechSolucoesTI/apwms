ALTER TABLE integracao_bling
  ADD COLUMN carga_catalogo_desde timestamptz;

ALTER TABLE produtos
  ADD COLUMN sincronizado_catalogo_em timestamptz,
  ADD COLUMN sincronizado_estrutura_em timestamptz;
