ALTER TABLE webhook_events
  ADD COLUMN integracao_id uuid,
  ADD COLUMN encaminhado_em timestamptz,
  ADD COLUMN falhou_em timestamptz;

CREATE INDEX idx_webhook_events_bling_pendentes ON webhook_events(id)
  WHERE provedor = 'bling' AND integracao_id IS NOT NULL
    AND processado_em IS NULL AND falhou_em IS NULL;

CREATE INDEX idx_webhook_events_bling_fornecedor ON webhook_events(integracao_id, (payload->>'id'), date DESC)
  WHERE provedor = 'bling' AND event IN ('product_supplier.created', 'product_supplier.updated');

CREATE INDEX idx_produto_composicoes_componente ON produto_composicoes(componente_id);

COMMENT ON COLUMN webhook_events.integracao_id IS 'Conexão identificada pela assinatura do recebimento Bling. Mantém o vínculo histórico após a remoção da conexão.';
COMMENT ON COLUMN webhook_events.encaminhado_em IS 'Primeiro encaminhamento do recebimento à fila de aplicação.';
COMMENT ON COLUMN webhook_events.processado_em IS 'Aplicação concluída para recebimentos Bling vinculados a uma conexão. Registros legados guardam a semântica anterior de encaminhamento.';
COMMENT ON COLUMN webhook_events.falhou_em IS 'Falha terminal após erro definitivo ou esgotamento das tentativas.';
