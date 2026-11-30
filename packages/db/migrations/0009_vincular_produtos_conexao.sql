-- Os produtos sincronizados ficaram com integracao_id nulo: a migration 0006 só
-- preenchia a coluna quando a empresa tinha UMA conexão. Com a Nadel CNC e a
-- órfã de teste, nenhum produto foi vinculado — e o UPDATE do webhook busca
-- por integracao_id, então nenhuma mudança do Bling chegava ao catálogo.
--
-- O vínculo correto é a conexão que tem access_token: é a única que de fato
-- sincronizou o catálogo.
--
-- Produtos: só atribui uma origem quando há uma única conexão autorizada.
-- Um registro sem vínculo só entra no catálogo se sua chave ainda estiver livre
-- na conexão de destino. Os registros em conflito ficam disponíveis para revisão.
WITH conexoes_autorizadas AS (
  SELECT id, empresa_id, count(*) OVER (PARTITION BY empresa_id) AS total
  FROM integracao_bling
  WHERE encrypted_access_token IS NOT NULL
),
candidatos AS (
  SELECT DISTINCT ON (p.empresa_id, p.id_bling)
    p.id,
    i.id AS integracao_id
  FROM produtos p
  JOIN conexoes_autorizadas i ON i.empresa_id = p.empresa_id AND i.total = 1
  WHERE p.integracao_id IS NULL
    AND p.id_bling IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM produtos existente
      WHERE existente.empresa_id = p.empresa_id
        AND existente.integracao_id = i.id
        AND existente.id_bling = p.id_bling
    )
  ORDER BY p.empresa_id, p.id_bling, p.id
)
UPDATE produtos p
SET integracao_id = candidatos.integracao_id, atualizado_em = now()
FROM candidatos
WHERE p.id = candidatos.id;

-- Mesmo raciocínio para o mapeamento MLB: um mesmo MLB não pode apontar para
-- dois produtos de unidades diferentes.
UPDATE mlb_sku_map m
SET integracao_id = i.id, atualizado_em = now()
FROM (
  SELECT DISTINCT ON (m2.mlb_id) m2.id, m2.empresa_id, m2.mlb_id
  FROM mlb_sku_map m2
  WHERE m2.integracao_id IS NULL
  ORDER BY m2.mlb_id, m2.id
) candidato
JOIN integracao_bling i
  ON i.empresa_id = candidato.empresa_id
 AND i.encrypted_access_token IS NOT NULL
WHERE m.id = candidato.id;

-- Mesmo raciocínio para depósitos (a tabela não tem atualizado_em).
UPDATE depositos d
SET integracao_id = i.id
FROM (
  SELECT DISTINCT ON (d2.descricao) d2.id, d2.empresa_id, d2.descricao
  FROM depositos d2
  WHERE d2.integracao_id IS NULL
  ORDER BY d2.descricao, d2.id
) candidato
JOIN integracao_bling i
  ON i.empresa_id = candidato.empresa_id
 AND i.encrypted_access_token IS NOT NULL
WHERE d.id = candidato.id;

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
