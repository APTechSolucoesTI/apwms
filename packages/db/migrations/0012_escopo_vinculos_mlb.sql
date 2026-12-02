ALTER TABLE mlb_sku_map
  ADD CONSTRAINT mlb_sku_map_empresa_conexao_mlb_sku_key
  UNIQUE NULLS NOT DISTINCT (empresa_id, integracao_id, mlb_id, sku);

ALTER TABLE mlb_sku_map DROP CONSTRAINT mlb_sku_map_mlb_id_sku_key;
