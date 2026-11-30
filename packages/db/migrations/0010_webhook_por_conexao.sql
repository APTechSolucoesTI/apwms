-- O webhook do Bling é por conexão: cada aplicativo Bling tem o seu próprio
-- client_secret, que é o segredo do HMAC. Com duas unidades (Nadel CNC e
-- Nadel Pneumática), o segredo de uma não vale para a outra — a assinatura
-- da outra conexão seria rejeitada.
--
-- A configuração de webhook passa a ter integracao_id: cada conexão Bling
-- valida a assinatura com o seu próprio segredo.
ALTER TABLE config_webhook
  ADD COLUMN IF NOT EXISTS integracao_id uuid REFERENCES integracao_bling(id) ON DELETE CASCADE;

COMMENT ON COLUMN config_webhook.integracao_id IS
  'Conexão Bling dona do webhook. O segredo do HMAC é o client_secret daquele aplicativo.';

CREATE INDEX IF NOT EXISTS idx_config_webhook_integracao ON config_webhook(integracao_id);

-- O mesmo vale para o Mercado Livre: a configuração é por conta conectada.
ALTER TABLE integracao_ml
  ADD COLUMN IF NOT EXISTS nome text NOT NULL DEFAULT 'Mercado Livre';

-- Cada conta ML conectada tem a sua própria configuração de webhook.
ALTER TABLE config_webhook
  ADD COLUMN IF NOT EXISTS integracao_ml_id uuid REFERENCES integracao_ml(id) ON DELETE CASCADE;

-- Os webhooks já cadastrados sem conexão são migrados para a conexão
-- autorizada da empresa; sem isso, ficariam sem segredo utilizável.
-- O segredo passa a ser o client_secret da conexão (criptografado), que é o
-- que o Bling usa para assinar os eventos.
UPDATE config_webhook w
SET integracao_id = i.id,
    segredo = COALESCE(i.encrypted_client_secret, w.segredo)
FROM integracao_bling i
WHERE w.integracao_id IS NULL
  AND w.provedor = 'bling'
  AND i.empresa_id = w.empresa_id
  AND i.encrypted_access_token IS NOT NULL
  AND i.encrypted_client_secret IS NOT NULL;

-- Índice único: um webhook ativo por conexão (o segredo é único por app).
CREATE UNIQUE INDEX IF NOT EXISTS idx_config_webhook_conexao
  ON config_webhook(provedor, integracao_id)
  WHERE integracao_id IS NOT NULL;
