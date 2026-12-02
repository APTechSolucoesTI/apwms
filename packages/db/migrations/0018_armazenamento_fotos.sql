ALTER TABLE produto_imagens ADD COLUMN url_armazenada text;

CREATE INDEX idx_produto_imagens_arquivo_local ON produto_imagens(empresa_id, produto_id, url_armazenada)
  WHERE url_armazenada IS NOT NULL;

COMMENT ON COLUMN produto_imagens.url_armazenada IS
  'Caminho autenticado da cópia raster da foto armazenada no volume do WMS.';
