-- O Bling usa IDs de produto de 11 dígitos (ex.: 16062216471), acima do limite do
-- integer (2.147.483.647). A coluna id_bling estava como integer e fazia TODA a
-- sincronização de produtos falhar com "value out of range for type integer",
-- zerando o catálogo inteiro.
ALTER TABLE produtos
  ALTER COLUMN id_bling TYPE bigint USING id_bling::bigint;

-- categoria_id recebe IDs do Bling com a mesma magnitude.
ALTER TABLE produtos
  ALTER COLUMN categoria_id TYPE bigint USING categoria_id::bigint;

-- Índice único por empresa: permite o upsert em lote usado pela sincronização
-- (antes ela fazia um SELECT + INSERT por produto, ~12 mil queries).
-- O índice é total (não parcial) porque o ON CONFLICT precisa inferir exatamente
-- estes campos; no PostgreSQL, NULLs são considered distintos entre si, então
-- produtos sem id_bling convivem sem conflito.
DELETE FROM produtos a
  USING produtos b
  WHERE a.empresa_id = b.empresa_id
    AND a.id_bling IS NOT NULL
    AND b.id_bling IS NOT NULL
    AND a.id_bling = b.id_bling
    AND a.criado_em > b.criado_em;

CREATE UNIQUE INDEX IF NOT EXISTS idx_produtos_empresa_id_bling
  ON produtos(empresa_id, id_bling);
