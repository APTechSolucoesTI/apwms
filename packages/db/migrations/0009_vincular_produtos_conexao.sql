-- Os produtos sincronizados ficaram com integracao_id nulo: a migration 0006 só
-- preenchia a coluna quando a empresa tinha UMA conexão. Com a Nadel CNC e a
-- órfã de teste, nenhum produto foi vinculado — e o UPDATE do webhook busca
-- por integracao_id, então nenhuma mudança do Bling chegava ao catálogo.
--
-- O vínculo correto é a conexão que tem access_token: é a única que de fato
-- sincronizou o catálogo.
--
-- Esta migration é idempotente e à prova de snapshot: o UPDATE avalia todas as
-- linhas de uma vez, então o NOT EXISTS não enxerga as linhas atualizadas na
-- mesma execução. Por isso o desempate é feito pelo DISTINCT ON (uma linha por
-- id_bling, a mais antiga), e não por um NOT EXISTS sobre o estado corrente.

-- Produtos: um produto por id_bling é vinculado à conexão autorizada; os demais
-- ficam sem vínculo, disponíveis para revisão — sem perder dados.
WITH candidatas AS (
  SELECT DISTINCT ON (p.empresa_id, p.id_bling)
    p.id,
    p.empresa_id,
    p.id_bling,
    i.id AS integracao_id
  FROM produtos p
  JOIN integracao_bling i
    ON i.empresa_id = p.empresa_id
   AND i.encrypted_access_token IS NOT NULL
  WHERE p.integracao_id IS NULL
    AND p.id_bling IS NOT NULL
  ORDER BY p.empresa_id, p.id_bling, p.id
)
UPDATE produtos p
SET integracao_id = c.integracao_id, atualizado_em = now()
FROM candidatas c
WHERE p.id = c.id;

-- Mesmo raciocínio para o mapeamento MLB: um mesmo MLB não pode apontar para
-- dois produtos de unidades diferentes.
WITH candidatas AS (
  SELECT DISTINCT ON (m.empresa_id, m.mlb_id)
    m.id,
    m.empresa_id,
    i.id AS integracao_id
  FROM mlb_sku_map m
  JOIN integracao_bling i
    ON i.empresa_id = m.empresa_id
   AND i.encrypted_access_token IS NOT NULL
  WHERE m.integracao_id IS NULL
  ORDER BY m.empresa_id, m.mlb_id, m.id
)
UPDATE mlb_sku_map m
SET integracao_id = c.integracao_id, atualizado_em = now()
FROM candidatas c
WHERE m.id = c.id;

-- Mesmo raciocínio para depósitos (a tabela não tem atualizado_em).
WITH candidatas AS (
  SELECT DISTINCT ON (d.empresa_id, d.descricao)
    d.id,
    d.empresa_id,
    i.id AS integracao_id
  FROM depositos d
  JOIN integracao_bling i
    ON i.empresa_id = d.empresa_id
   AND i.encrypted_access_token IS NOT NULL
  WHERE d.integracao_id IS NULL
  ORDER BY d.empresa_id, d.descricao, d.id
)
UPDATE depositos d
SET integracao_id = c.integracao_id
FROM candidatas c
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
