-- O client_secret do aplicativo Bling é necessário para renovar o access_token
-- (expira em 6 horas) e para assinar o webhook HMAC. Precisa de coluna própria:
-- antes ele compartilhava a coluna do refresh_token.
ALTER TABLE integracao_bling ADD COLUMN IF NOT EXISTS encrypted_client_secret text;

COMMENT ON COLUMN integracao_bling.encrypted_client_secret IS
  'Client Secret do aplicativo Bling, criptografado. Usado na renovação de token e na assinatura HMAC do webhook.';

-- Copia o valor atual do refresh_token (usado provisoriamente como client_secret)
-- para a nova coluna, preservando o refresh_token existente.
UPDATE integracao_bling
SET encrypted_client_secret = encrypted_refresh_token
WHERE encrypted_client_secret IS NULL
  AND encrypted_refresh_token IS NOT NULL
  AND encrypted_access_token IS NULL;

-- Mesmo ajuste para o Mercado Livre: o client_secret é necessário para renovar
-- o access_token (expira em 6 horas).
ALTER TABLE integracao_ml ADD COLUMN IF NOT EXISTS encrypted_client_secret text;

COMMENT ON COLUMN integracao_ml.encrypted_client_secret IS
  'Client Secret do aplicativo Mercado Livre, criptografado. Usado na renovação de token.';

UPDATE integracao_ml
SET encrypted_client_secret = encrypted_refresh_token
WHERE encrypted_client_secret IS NULL
  AND encrypted_refresh_token IS NOT NULL
  AND encrypted_access_token IS NULL;

