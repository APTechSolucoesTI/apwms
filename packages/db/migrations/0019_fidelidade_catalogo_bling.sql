ALTER TABLE produtos
  ADD COLUMN excluido_bling_em timestamptz,
  ADD COLUMN id_bling_produto_pai bigint,
  ADD COLUMN nome_variacao_bling text,
  ADD COLUMN ordem_variacao_bling integer,
  ADD COLUMN herda_dados_pai_bling boolean,
  ADD CONSTRAINT produtos_bling_pai_valido CHECK (
    id_bling_produto_pai IS NULL OR (
      integracao_id IS NOT NULL AND id_bling IS NOT NULL
      AND id_bling_produto_pai > 0 AND id_bling_produto_pai <> id_bling
    )
  );

CREATE INDEX idx_produtos_bling_pai
  ON produtos(empresa_id, integracao_id, id_bling_produto_pai)
  WHERE id_bling_produto_pai IS NOT NULL;

COMMENT ON COLUMN produtos.excluido_bling_em IS
  'Data em que o WMS confirmou a exclusão no Bling. A linha e seu histórico operacional são preservados.';

COMMENT ON COLUMN produtos.id_bling_produto_pai IS
  'Identificador do produto pai no catálogo Bling da mesma conexão. Pode chegar antes do cadastro do pai.';

COMMENT ON COLUMN produtos.localizacao_bling IS
  'Localização atual informada pelo Bling. Referência independente do endereço operacional do WMS.';

ALTER TABLE produto_imagens ADD COLUMN anexo_bling_id bigint;

COMMENT ON COLUMN produto_imagens.anexo_bling_id IS
  'Identificador estável do anexo interno do Bling para reaproveitar a cópia local quando o link assinado muda.';
