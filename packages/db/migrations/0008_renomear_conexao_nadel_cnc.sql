-- A conexão Bling da Nadel CNC foi cadastrada antes de existir o conceito de
-- "nome" da conexão (a migration 0006 criou a coluna e batizou de "Bling").
-- Ela é a única autorizada e aponta para a empresa NADEL CNC AUTOMACAO LTDA
-- no Bling (empresa_bling_id 48bf949a74babc2b650e39ceb8933be0), então ganha
-- o nome "Nadel CNC".
UPDATE integracao_bling
SET nome = 'Nadel CNC'
WHERE empresa_bling_id = '48bf949a74babc2b650e39ceb8933be0'
  AND nome <> 'Nadel CNC';

-- A conexão que sobrou ("Bling", sem token e sem empresa no Bling) foi criada
-- por engano durante um teste de credencial. Sem token ela não serve para nada
-- e só polui a tela de integrações.
DELETE FROM integracao_bling
WHERE encrypted_access_token IS NULL
  AND empresa_bling_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM produtos p WHERE p.integracao_id = integracao_bling.id
  );
