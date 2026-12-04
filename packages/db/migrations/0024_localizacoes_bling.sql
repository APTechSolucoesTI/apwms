ALTER TABLE produtos ADD COLUMN localizacao_bling_ignorada text;
ALTER TABLE produto_localizacoes ADD COLUMN bling_referencia text;

CREATE FUNCTION normalizar_endereco_estoque(endereco text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$ SELECT nullif(lower(btrim(endereco)), '') $$;

CREATE INDEX idx_estoque_bins_etiqueta_normalizada
  ON estoque_bins (empresa_id, normalizar_endereco_estoque(etiqueta));
CREATE INDEX idx_estoque_bins_codigo_normalizado
  ON estoque_bins (empresa_id, normalizar_endereco_estoque(codigo));
CREATE INDEX idx_estoque_movimentos_posicao
  ON estoque_movimentos (localizacao_id) WHERE localizacao_id IS NOT NULL;

COMMENT ON COLUMN produtos.localizacao_bling_ignorada IS
  'Referência que o operador desvinculou explicitamente, até o endereço do Bling mudar.';
COMMENT ON COLUMN produto_localizacoes.bling_referencia IS
  'Endereço do Bling que originou um vínculo automático; identifica os vínculos temporários de saldo zero.';

CREATE FUNCTION sincronizar_localizacao_bling(p_empresa_id uuid, p_produto_id uuid) RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  produto produtos%ROWTYPE;
  endereco text;
  destino estoque_bins%ROWTYPE;
  local_padrao uuid;
  posicao uuid;
  principal_id uuid;
  endereco_principal text;
  posicoes_removidas integer;
BEGIN
  SELECT p.* INTO produto FROM produtos p
    JOIN integracao_bling i ON i.id = p.integracao_id AND i.empresa_id = p.empresa_id
    WHERE p.id = p_produto_id AND p.empresa_id = p_empresa_id AND p.id_bling IS NOT NULL
      AND p.excluido_bling_em IS NULL AND p.situacao <> 'E'
    FOR UPDATE OF p;
  IF NOT FOUND THEN RETURN; END IF;

  endereco := normalizar_endereco_estoque(produto.localizacao_bling);
  IF length(btrim(produto.localizacao_bling)) > 200 THEN RETURN; END IF;
  IF produto.localizacao_bling_ignorada IS NOT NULL
      AND endereco IS DISTINCT FROM normalizar_endereco_estoque(produto.localizacao_bling_ignorada) THEN
    UPDATE produtos SET localizacao_bling_ignorada = NULL
      WHERE id = p_produto_id AND empresa_id = p_empresa_id;
    produto.localizacao_bling_ignorada := NULL;
  END IF;

  IF endereco IS NOT NULL AND endereco IS DISTINCT FROM normalizar_endereco_estoque(produto.localizacao_bling_ignorada) THEN
    SELECT b.* INTO destino FROM estoque_bins b WHERE b.empresa_id = p_empresa_id
      AND (normalizar_endereco_estoque(b.etiqueta) = endereco OR normalizar_endereco_estoque(b.codigo) = endereco)
      ORDER BY (normalizar_endereco_estoque(b.etiqueta) = endereco) DESC NULLS LAST, b.criado_em, b.id LIMIT 1;

    IF NOT FOUND THEN
      -- O cadastro manual usa a mesma chave ao criar ou editar o identificador.
      PERFORM pg_advisory_xact_lock(hashtextextended('endereco-estoque:' || p_empresa_id::text || ':' || endereco, 0));
      SELECT b.* INTO destino FROM estoque_bins b WHERE b.empresa_id = p_empresa_id
        AND (normalizar_endereco_estoque(b.etiqueta) = endereco OR normalizar_endereco_estoque(b.codigo) = endereco)
        ORDER BY (normalizar_endereco_estoque(b.etiqueta) = endereco) DESC NULLS LAST, b.criado_em, b.id LIMIT 1;

      IF NOT FOUND THEN
        INSERT INTO estoque_locais (empresa_id, nome, tipo)
          VALUES (p_empresa_id, 'Importadas do Bling', 'area') ON CONFLICT DO NOTHING;
        SELECT l.id INTO local_padrao FROM estoque_locais l
          WHERE l.empresa_id = p_empresa_id AND l.parent_id IS NULL AND l.ativo
            AND lower(l.nome) = 'importadas do bling';
        IF local_padrao IS NOT NULL THEN
          INSERT INTO estoque_bins (empresa_id, local_id, codigo, nome, etiqueta)
            VALUES (p_empresa_id, local_padrao,
              CASE WHEN length(endereco) <= 100 THEN btrim(produto.localizacao_bling) ELSE 'BLING-' || md5(endereco) END,
              left(btrim(produto.localizacao_bling), 120), btrim(produto.localizacao_bling))
            RETURNING * INTO destino;
        END IF;
      END IF;
    END IF;
  END IF;

  IF destino.id IS NOT NULL AND destino.ativo AND EXISTS (
    SELECT 1 FROM estoque_locais l WHERE l.id = destino.local_id AND l.empresa_id = p_empresa_id AND l.ativo
  ) THEN
    SELECT p.id INTO posicao FROM produto_localizacoes p
      WHERE p.empresa_id = p_empresa_id AND p.produto_id = p_produto_id
        AND (p.bin_id = destino.id OR (p.bin_id IS NULL AND normalizar_endereco_estoque(p.localizacao) IN (
          endereco, normalizar_endereco_estoque(destino.codigo), normalizar_endereco_estoque(destino.etiqueta)
        )))
      ORDER BY (p.bin_id IS NOT NULL) DESC, p.quantidade_validada DESC, (p.origem = 'wms') DESC, p.criado_em, p.id LIMIT 1;

    IF posicao IS NULL THEN
      INSERT INTO produto_localizacoes (empresa_id, produto_id, integracao_id, bin_id, localizacao, origem, bling_referencia)
        VALUES (p_empresa_id, p_produto_id, produto.integracao_id, destino.id, btrim(produto.localizacao_bling), 'bling', endereco)
        RETURNING id INTO posicao;
    ELSE
      UPDATE produto_localizacoes SET bin_id = destino.id,
        bling_referencia = CASE WHEN origem = 'bling' THEN endereco ELSE bling_referencia END,
        atualizado_em = now()
      WHERE empresa_id = p_empresa_id AND id = posicao
        AND (bin_id IS DISTINCT FROM destino.id OR (origem = 'bling' AND bling_referencia IS DISTINCT FROM endereco));
    END IF;
  END IF;

  -- Remove somente rascunhos automáticos antigos, sem saldo ou histórico operacional.
  DELETE FROM produto_localizacoes p
    WHERE p.empresa_id = p_empresa_id AND p.produto_id = p_produto_id AND p.id IS DISTINCT FROM posicao
      AND p.origem = 'bling' AND p.bling_referencia IS NOT NULL AND p.bling_referencia IS DISTINCT FROM endereco
      AND NOT p.quantidade_validada AND p.quantidade = 0 AND p.quantidade_reservada = 0 AND p.observacao IS NULL
      AND NOT EXISTS (SELECT 1 FROM estoque_movimentos m WHERE m.localizacao_id = p.id);
  GET DIAGNOSTICS posicoes_removidas = ROW_COUNT;

  SELECT p.id, COALESCE(b.etiqueta, b.codigo, p.localizacao) INTO principal_id, endereco_principal
    FROM produto_localizacoes p LEFT JOIN estoque_bins b ON b.empresa_id = p.empresa_id AND b.id = p.bin_id
    LEFT JOIN estoque_locais l ON l.empresa_id = p.empresa_id AND l.id = b.local_id
    WHERE p.empresa_id = p_empresa_id AND p.produto_id = p_produto_id AND COALESCE(b.ativo, true) AND COALESCE(l.ativo, true)
    ORDER BY p.principal DESC, (p.origem = 'wms') DESC, (p.id = posicao) DESC NULLS LAST, p.criado_em, p.id LIMIT 1;

  UPDATE produto_localizacoes SET principal = (id IS NOT DISTINCT FROM principal_id), atualizado_em = now()
    WHERE empresa_id = p_empresa_id AND produto_id = p_produto_id AND principal IS DISTINCT FROM (id IS NOT DISTINCT FROM principal_id);

  -- Referências textuais legadas sem vínculo ainda podem representar uma decisão operacional.
  IF principal_id IS NOT NULL OR posicoes_removidas > 0 OR EXISTS (
    SELECT 1 FROM produto_localizacoes p WHERE p.empresa_id = p_empresa_id AND p.produto_id = p_produto_id
  ) OR normalizar_endereco_estoque(produto.localizacao_wms) IS NOT DISTINCT FROM endereco THEN
    UPDATE produtos SET localizacao_wms = endereco_principal
      WHERE id = p_produto_id AND empresa_id = p_empresa_id AND localizacao_wms IS DISTINCT FROM endereco_principal;
  END IF;
END;
$$;

-- Usa apenas as referências já recuperadas pela sincronização. Não consulta o Bling nem replica saldos.
SELECT sincronizar_localizacao_bling(p.empresa_id, p.id)
FROM produtos p JOIN integracao_bling i ON i.id = p.integracao_id AND i.empresa_id = p.empresa_id
WHERE p.id_bling IS NOT NULL AND p.excluido_bling_em IS NULL AND p.situacao <> 'E'
  AND normalizar_endereco_estoque(p.localizacao_bling) IS NOT NULL
ORDER BY p.empresa_id, normalizar_endereco_estoque(p.localizacao_bling), p.id;
