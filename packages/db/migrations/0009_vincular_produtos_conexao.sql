-- Os produtos sincronizados ficaram com integracao_id nulo: a migration 0006 só
-- preenchia a coluna quando a empresa tinha UMA conexão. Com a Nadel CNC e a
-- órfã de teste, nenhum produto foi vinculado — e o UPDATE do webhook busca
-- por integracao_id, então nenhuma mudança do Bling chegava ao catálogo.
--
-- O vínculo correto é a conexão que tem access_token: é a única que de fato
-- sincronizou o catálogo.
UPDATE produtos p
SET integracao_id = i.id
FROM integracao_bling i
WHERE i.empresa_id = p.empresa_id
  AND p.integracao_id IS NULL
  AND i.encrypted_access_token IS NOT NULL;

-- O mesmo para o mapeamento MLB e os depósitos.
UPDATE mlb_sku_map m
SET integracao_id = i.id
FROM integracao_bling i
WHERE i.empresa_id = m.empresa_id
  AND m.integracao_id IS NULL
  AND i.encrypted_access_token IS NOT NULL;

UPDATE depositos d
SET integracao_id = i.id
FROM integracao_bling i
WHERE i.empresa_id = d.empresa_id
  AND d.integracao_id IS NULL
  AND i.encrypted_access_token IS NOT NULL;

-- Diagnóstico: quantos produtos seguem sem vínculo. Se sobrar algum, é porque
-- a empresa não tem nenhuma conexão autorizada.
DO $$
DECLARE
  orfaos integer;
BEGIN
  SELECT count(*) INTO orfaos FROM produtos WHERE integracao_id IS NULL;
  IF orfaos > 0 THEN
    RAISE NOTICE 'produtos sem vínculo de conexão: %', orfaos;
  END IF;
END $$;
