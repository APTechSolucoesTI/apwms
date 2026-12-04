ALTER TABLE empresas
  ADD COLUMN razao_social text,
  ADD COLUMN cnpj text CHECK (cnpj IS NULL OR cnpj ~ '^[0-9]{14}$'),
  ADD COLUMN logo_url text,
  ADD COLUMN ativo boolean NOT NULL DEFAULT true;

CREATE INDEX idx_empresa_usuarios_usuario_empresa ON empresa_usuarios (usuario_id, empresa_id);

-- Preserve o ID, o slug e todos os vínculos do tenant legado.
DO $$
DECLARE
  id_cnc uuid;
  total_autorizadas integer;
BEGIN
  SELECT e.id INTO id_cnc FROM empresas e
  WHERE e.slug IN ('nadel', 'nadel-cnc')
  ORDER BY EXISTS (SELECT 1 FROM integracao_bling b
    WHERE b.empresa_id = e.id AND b.empresa_bling_id IS NOT NULL AND b.encrypted_access_token IS NOT NULL) DESC,
    (e.slug = 'nadel') DESC
  LIMIT 1;

  IF id_cnc IS NULL THEN
    SELECT count(DISTINCT b.empresa_id), min(b.empresa_id::text)::uuid
      INTO total_autorizadas, id_cnc
    FROM integracao_bling b
    WHERE b.empresa_bling_id IS NOT NULL AND b.encrypted_access_token IS NOT NULL;
    IF total_autorizadas > 1 THEN
      RAISE EXCEPTION 'Cadastro legado ambíguo. Identifique o slug da Nadel CNC antes desta migração.';
    END IF;
  END IF;

  IF id_cnc IS NULL THEN
    INSERT INTO empresas (nome, slug) VALUES ('Nadel CNC', 'nadel') RETURNING id INTO id_cnc;
  ELSE
    UPDATE empresas SET nome = 'Nadel CNC', atualizado_em = now()
    WHERE id = id_cnc AND nome <> 'Nadel CNC';
  END IF;

  WITH novas AS (
    INSERT INTO empresas (nome, slug)
    VALUES ('ND Pneumática', 'nd-pneumatica'), ('Nadel Ferramentas', 'nadel-ferramentas')
    ON CONFLICT (slug) DO NOTHING
    RETURNING id
  )
  INSERT INTO empresa_usuarios (empresa_id, usuario_id, papel)
  SELECT novas.id, vinculo.usuario_id, 'admin'
  FROM novas CROSS JOIN empresa_usuarios vinculo
  JOIN usuarios usuario ON usuario.id = vinculo.usuario_id AND usuario.ativo
  WHERE vinculo.empresa_id = id_cnc AND vinculo.papel = 'admin'
  ON CONFLICT (empresa_id, usuario_id) DO NOTHING;
END;
$$;

ALTER TABLE remessas_full
  DROP CONSTRAINT remessas_full_id_remessa_ml_key,
  ADD CONSTRAINT remessas_full_empresa_referencia_key UNIQUE (empresa_id, id_remessa_ml);

ALTER TABLE webhook_events
  DROP CONSTRAINT webhook_events_provedor_event_id_key,
  ADD CONSTRAINT webhook_events_empresa_provedor_event_key UNIQUE NULLS NOT DISTINCT (empresa_id, provedor, event_id);
