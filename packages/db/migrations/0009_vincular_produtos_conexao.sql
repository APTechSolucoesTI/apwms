-- Os produtos sincronizados ficaram com integracao_id nulo: a migration 0006 só
-- preenchia a coluna quando a empresa tinha UMA conexão. Com a Nadel CNC e a
-- órfã de teste, nenhum produto foi vinculado -- e o UPDATE do webhook busca
-- por integracao_id, então nenhuma mudança do Bling chegava ao catálogo.
--
-- Esta migration é idempotente: primeiro desvincula todos os produtos (para
-- limpar eventuais vínculos incorretos deixados por migrations anteriores),
-- depois vincula cada produto à conexão autorizada (a que tem access_token).
-- Quando há produtos com o mesmo id_bling na mesma empresa (mesmo SKU em
-- unidades diferentes), apenas um é vinculado; os demais ficam sem vínculo e
-- podem ser revisados manualmente na tela de Integrações.
--
-- Desvincula tudo primeiro para garantir consistência mesmo em reexecução.
UPDATE produtos p
SET integracao_id = NULL
WHERE p.integracao_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM integracao_bling i
    WHERE i.id = p.integracao_id
      AND i.empresa_id = p.empresa_id
      AND i.encrypted_access_token IS NOT NULL
  );

-- Vincula cada produto à conexão autorizada da sua empresa. O DISTINCT ON
-- escolhe UM produto por id_bling entre os que ainda não têm vínculo -- os
-- demais ficam sem vínculo para revisão manual. Importante: a escolha é feita
-- só entre os não vinculados; se escolhesse um já vinculado, o UPDATE tentaria
-- gravar uma chave já ocupada e o índice único derrubaria a migration.
WITH conexoes_autorizadas AS (
  SELECT id, empresa_id
  FROM integracao_bling
  WHERE encrypted_access_token IS NOT NULL
),
candidatos AS (
  SELECT DISTINCT ON (p.empresa_id, p.id_bling)
    p.id,
    i.id AS integracao_id
  FROM produtos p
  JOIN conexoes_autorizadas i
    ON i.empresa_id = p.empresa_id
  WHERE p.integracao_id IS NULL
    AND p.id_bling IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM produtos ja_vinculado
      WHERE ja_vinculado.empresa_id = p.empresa_id
        AND ja_vinculado.integracao_id = i.id
        AND ja_vinculado.id_bling = p.id_bling
    )
  ORDER BY p.empresa_id, p.id_bling, p.id
)
UPDATE produtos p
SET integracao_id = c.integracao_id, atualizado_em = now()
FROM candidatos c
WHERE p.id = c.id;

-- Mesmo raciocínio para o mapeamento MLB: um mesmo MLB não pode apontar para
-- dois produtos de unidades diferentes.
WITH conexoes_autorizadas AS (
  SELECT id, empresa_id
  FROM integracao_bling
  WHERE encrypted_access_token IS NOT NULL
),
candidatos AS (
  SELECT DISTINCT ON (m.empresa_id, m.mlb_id)
    m.id,
    i.id AS integracao_id
  FROM mlb_sku_map m
  JOIN conexoes_autorizadas i
    ON i.empresa_id = m.empresa_id
  WHERE m.integracao_id IS NULL
    AND m.mlb_id IS NOT NULL
  ORDER BY m.empresa_id, m.mlb_id, m.id
)
UPDATE mlb_sku_map m
SET integracao_id = c.integracao_id, atualizado_em = now()
FROM candidatos c
WHERE m.id = c.id;

-- Mesmo raciocínio para depósitos (a tabela não tem updated_at).
WITH conexoes_autorizadas AS (
  SELECT id, empresa_id
  FROM integracao_bling
  WHERE encrypted_access_token IS NOT NULL
),
candidatos AS (
  SELECT DISTINCT ON (d.empresa_id, d.descricao)
    d.id,
    i.id AS integracao_id
  FROM depositos d
  JOIN conexoes_autorizadas i
    ON i.empresa_id = d.empresa_id
  WHERE d.integracao_id IS NULL
  ORDER BY d.empresa_id, d.descricao, d.id
)
UPDATE depositos d
SET integracao_id = c.integracao_id
FROM candidatos c
WHERE d.id = c.id;

-- Diagnóstico: relató quais registros seguem sem vínculo. Se sobrar algo, é porque
-- a empresa não tem nenhuma conexão autorizada, ou porque há chaves duplicadas
-- que não podem ser vinculadas sem perder dados.
DO $$
DECLARE
  prod_sem_vinculo integer;
  mlb_sem_vinculo integer;
  dep_sem_vinculo integer;
BEGIN
  SELECT count(*) INTO prod_sem_vinculo FROM produtos WHERE integracao_id IS NULL AND id_bling IS NOT NULL;
  SELECT count(*) INTO mlb_sem_vinculo FROM mlb_sku_map WHERE integracao_id IS NULL;
  SELECT count(*) INTO dep_sem_vinculo FROM depositos WHERE integracao_id IS NULL;

  IF prod_sem_vinculo > 0 THEN
    RAISE NOTICE 'produtos sem vínculo de conexão: %', prod_sem_vinculo;
  END IF;
  IF mlb_sem_vinculo > 0 THEN
    RAISE NOTICE 'mlb_sku_map sem vínculo de conexão: %', mlb_sem_vinculo;
  END IF;
  IF dep_sem_vinculo > 0 THEN
    RAISE NOTICE 'depósitos sem vínculo de conexão: %', dep_sem_vinculo;
  END IF;
END $$;
