ALTER TABLE produtos ADD COLUMN localizacao_bling text;

COMMENT ON COLUMN produtos.localizacao_bling IS
  'Primeira localização informada pelo detalhe do produto no Bling. Referência separada do endereço operacional WMS.';

-- A migração 0011 também marcou posições legadas do WMS como origem 'bling'.
-- A referência será preenchida quando o Bling fornecer o valor no detalhe.
