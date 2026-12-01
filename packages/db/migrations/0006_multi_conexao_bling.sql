-- Multi-tenant: a Nadel tem três empresas no Bling (Nadel CNC, Nadel Pneumática e
-- Nadel Ferramentas). Cada uma tem sua própria credencial, seu próprio token e
-- seu próprio catálogo. A tabela integracao_bling guardava UM registro por
-- empresa do WMS, o que impossibilizou conectar as três.
--
-- A migration dá identidade própria à integração: nome, empresa do Bling e
-- vínculo do catálogo sincronizado com a conexão de origem.
ALTER TABLE integracao_bling
  ADD COLUMN IF NOT EXISTS nome text NOT NULL DEFAULT 'Bling';

COMMENT ON COLUMN integracao_bling.nome IS
  'Nome da conexão Bling. Uma empresa do WMS pode ter várias (ex.: as três unidades da Nadel).';

-- Identifica a empresa no Bling: as três unidades têm ids diferentes lá, e é
-- isso que permite ao operador saber qual conexão é qual.
ALTER TABLE integracao_bling
  ADD COLUMN IF NOT EXISTS empresa_bling_nome text;

-- O id do produto carrega o vínculo com o catálogo: cada conexão tem produtos
-- próprios. Sem isso, as três unidades escreveriam no mesmo catálogo.
ALTER TABLE produtos
  ADD COLUMN IF NOT EXISTS integracao_id uuid REFERENCES integracao_bling(id) ON DELETE CASCADE;

COMMENT ON COLUMN produtos.integracao_id IS
  'Integração Bling de origem do produto. Isola o catálogo de cada conexão.';

CREATE INDEX IF NOT EXISTS idx_produtos_integracao ON produtos(integracao_id);

-- O mapeamento MLB também precisa ser isolado por conexão: o mesmo MLB não
-- pode apontar para dois SKUs de unidades diferentes.
ALTER TABLE mlb_sku_map
  ADD COLUMN IF NOT EXISTS integracao_id uuid REFERENCES integracao_bling(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_mlb_sku_map_integracao ON mlb_sku_map(integracao_id);

-- Os depósitos também são por unidade: cada conexão tem os seus.
ALTER TABLE depositos
  ADD COLUMN IF NOT EXISTS integracao_id uuid REFERENCES integracao_bling(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_depositos_integracao ON depositos(integracao_id);

-- Nomeia as integrações já existentes e desduplica o rótulo, para que o
-- índice único abaixo possa ser criado mesmo com mais de uma linha por empresa.
UPDATE integracao_bling
SET nome = COALESCE(empresa_bling_nome, 'Bling')
WHERE nome = 'Bling';

WITH numeradas AS (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY empresa_id, nome ORDER BY atualizado_em, id) AS pos
  FROM integracao_bling
)
UPDATE integracao_bling i
SET nome = i.nome || ' (' || numeradas.pos || ')'
FROM numeradas
WHERE numeradas.id = i.id AND numeradas.pos > 1;

-- Índice único de (empresa, nome): permite localizar a conexão pelo nome e
-- impede dois rótulos iguais na mesma empresa.
CREATE UNIQUE INDEX IF NOT EXISTS idx_integracao_bling_empresa_nome
  ON integracao_bling(empresa_id, nome);

-- Os produtos já sincronizados pertencem à integração existente da empresa.
--
-- Cada produto é vinculado a UMA conexão (a autorizada mais antiga). O UPDATE
-- anterior (FROM integracao_bling com NOT EXISTS sobre as outras conexões)
-- vinculava o mesmo produto a TODAS as conexões da empresa, e o índice único
-- (empresa_id, integracao_id, id_bling) derrubava a migration.
--
-- Quando há produtos com o mesmo id_bling na mesma empresa (mesmo SKU em
-- unidades diferentes do Bling), só um é vinculado: os demais ficam sem
-- vínculo, disponíveis para revisão. E nenhum produto é vinculado se já
-- existe outro com o mesmo id_bling vinculado -- senão o índice único
-- (empresa_id, integracao_id, id_bling) seria violado.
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
        AND ja_vinculado.integracao_id IS NOT NULL
        AND ja_vinculado.id_bling = p.id_bling
    )
  ORDER BY p.empresa_id, p.id_bling, p.id
)
UPDATE produtos p
SET integracao_id = c.integracao_id, atualizado_em = now()
FROM candidatos c
WHERE p.id = c.id;

-- Índice único do catálogo por conexão: o mesmo id de produto pode existir em
-- duas unidades (Bling dá ids globais, mas o WMS isola por conexão). É o que
-- permite o upsert em lote da sincronização.
DROP INDEX IF EXISTS idx_produtos_empresa_id_bling;
CREATE UNIQUE INDEX IF NOT EXISTS idx_produtos_empresa_integracao_id_bling
  ON produtos(empresa_id, integracao_id, id_bling);