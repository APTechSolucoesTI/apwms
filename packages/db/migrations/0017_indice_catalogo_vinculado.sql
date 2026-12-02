-- A listagem reconhece cópias anteriores por empresa, ID Bling e código normalizado.
CREATE INDEX idx_produtos_vinculados_catalogo
  ON produtos (empresa_id, id_bling, lower(btrim(codigo)))
  WHERE integracao_id IS NOT NULL AND id_bling IS NOT NULL;
