ALTER TABLE produtos ADD COLUMN localizacao_wms_assumida boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN produtos.localizacao_wms_assumida IS
  'Depois do primeiro vínculo ou de uma decisão manual, apenas o WMS administra as posições físicas.';

UPDATE produtos p SET localizacao_wms_assumida = true
WHERE normalizar_endereco_estoque(p.localizacao_wms) IS NOT NULL
  OR p.localizacao_bling_ignorada IS NOT NULL
  OR EXISTS (SELECT 1 FROM produto_localizacoes l WHERE l.empresa_id = p.empresa_id AND l.produto_id = p.id)
  OR EXISTS (SELECT 1 FROM estoque_movimentos m WHERE m.empresa_id = p.empresa_id AND m.produto_id = p.id);

CREATE OR REPLACE FUNCTION sincronizar_localizacao_bling(p_empresa_id uuid, p_produto_id uuid) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  produto produtos%ROWTYPE;
  endereco text;
  destino estoque_bins%ROWTYPE;
  local_padrao uuid;
BEGIN
  SELECT p.* INTO produto FROM produtos p
    JOIN integracao_bling i ON i.id = p.integracao_id AND i.empresa_id = p.empresa_id
    WHERE p.id = p_produto_id AND p.empresa_id = p_empresa_id AND p.id_bling IS NOT NULL
      AND NOT p.localizacao_wms_assumida AND p.excluido_bling_em IS NULL AND p.situacao <> 'E'
    FOR UPDATE OF p;
  IF NOT FOUND THEN RETURN; END IF;

  IF normalizar_endereco_estoque(produto.localizacao_wms) IS NOT NULL
      OR produto.localizacao_bling_ignorada IS NOT NULL
      OR EXISTS (SELECT 1 FROM produto_localizacoes l WHERE l.empresa_id = p_empresa_id AND l.produto_id = p_produto_id) THEN
    UPDATE produtos SET localizacao_wms_assumida = true WHERE id = p_produto_id AND empresa_id = p_empresa_id;
    RETURN;
  END IF;

  endereco := normalizar_endereco_estoque(produto.localizacao_bling);
  IF endereco IS NULL OR length(btrim(produto.localizacao_bling)) > 200 THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('endereco-estoque:' || p_empresa_id::text || ':' || endereco, 0));
  SELECT b.* INTO destino FROM estoque_bins b WHERE b.empresa_id = p_empresa_id
    AND (normalizar_endereco_estoque(b.etiqueta) = endereco OR normalizar_endereco_estoque(b.codigo) = endereco)
    ORDER BY (normalizar_endereco_estoque(b.etiqueta) = endereco) DESC NULLS LAST, b.criado_em, b.id LIMIT 1;
  IF NOT FOUND THEN
    INSERT INTO estoque_locais (empresa_id, nome, tipo)
      VALUES (p_empresa_id, 'Importadas do Bling', 'area') ON CONFLICT DO NOTHING;
    SELECT l.id INTO local_padrao FROM estoque_locais l WHERE l.empresa_id = p_empresa_id
      AND l.parent_id IS NULL AND l.ativo AND lower(l.nome) = 'importadas do bling';
    IF local_padrao IS NULL THEN RETURN; END IF;
    INSERT INTO estoque_bins (empresa_id, local_id, codigo, nome, etiqueta)
      VALUES (p_empresa_id, local_padrao,
        CASE WHEN length(endereco) <= 100 THEN btrim(produto.localizacao_bling) ELSE 'BLING-' || md5(endereco) END,
        left(btrim(produto.localizacao_bling), 120), btrim(produto.localizacao_bling))
      RETURNING * INTO destino;
  END IF;
  IF NOT destino.ativo OR NOT EXISTS (
    SELECT 1 FROM estoque_locais l WHERE l.id = destino.local_id AND l.empresa_id = p_empresa_id AND l.ativo
  ) THEN RETURN; END IF;

  INSERT INTO produto_localizacoes (empresa_id, produto_id, integracao_id, bin_id, localizacao, principal, origem, bling_referencia)
    VALUES (p_empresa_id, p_produto_id, produto.integracao_id, destino.id, btrim(produto.localizacao_bling), true, 'bling', endereco);
  UPDATE produtos SET localizacao_wms_assumida = true, localizacao_wms = coalesce(destino.etiqueta, destino.codigo)
    WHERE id = p_produto_id AND empresa_id = p_empresa_id;
END;
$$;
