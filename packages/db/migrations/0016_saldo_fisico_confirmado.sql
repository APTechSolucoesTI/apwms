ALTER TABLE produto_localizacoes
  ADD COLUMN quantidade_validada boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN produto_localizacoes.quantidade_validada IS
  'Quantidade física informada no WMS. Saldos anteriores e referências importadas exigem conferência.';
