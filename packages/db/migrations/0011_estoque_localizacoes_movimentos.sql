-- Modelo de estoque do WMS.
--
-- O Bling guarda UMA localização por produto (produtos.estoque.localizacao) e
-- os saldos agregados por depósito (GET /estoques/saldos). Mas a operação real
-- de um CD precisa de mais:
--
--   - um mesmo produto pode ocupar MAIS DE UMA posição de estoque;
--   - cada posição tem quantidade própria, dentro de um depósito;
--   - toda entrada e saída precisa ser rastreável.
--
-- A tabela produtos.localizacao_wms (texto) não dá conta disso: é uma string
-- solta, sem depósito, sem quantidade, sem histórico. Estas tabelas passam a
-- ser a fonte da verdade do estoque; produtos.localizacao_wms vira um espelho
-- da PRIMEIRA posição, mantido para as telas que precisam só de uma referência.

-- ---------------------------------------------------------------------------
-- Localizações: as posições de estoque ocupadas por um produto.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS produto_localizacoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  produto_id uuid NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
  integracao_id uuid REFERENCES integracao_bling(id) ON DELETE CASCADE,
  deposito_id uuid REFERENCES depositos(id) ON DELETE SET NULL,
  /** A posição no depósito (ex.: "A-01-02", "14A"). */
  localizacao text NOT NULL,
  /** Quantidade nesta posição. */
  quantidade numeric NOT NULL DEFAULT 0,
  /** Estoque reservado nesta posição (a diferença para o total é o disponível). */
  quantidade_reservada numeric NOT NULL DEFAULT 0,
  /** Posição marcada como principal — é a que aparece como "Localização WMS". */
  principal boolean NOT NULL DEFAULT false,
  /** Origem do dado: 'bling' (importado) ou 'wms' (digitado pelo operador). */
  origem text NOT NULL DEFAULT 'wms',
  observacao text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_produto_localizacoes_unica
  ON produto_localizacoes(produto_id, coalesce(deposito_id, '00000000-0000-0000-0000-000000000000'::uuid), localizacao);
CREATE INDEX IF NOT EXISTS idx_produto_localizacoes_produto ON produto_localizacoes(produto_id);
CREATE INDEX IF NOT EXISTS idx_produto_localizacoes_localizacao ON produto_localizacoes(localizacao);
CREATE INDEX IF NOT EXISTS idx_produto_localizacoes_deposito ON produto_localizacoes(deposito_id);
CREATE INDEX IF NOT EXISTS idx_produto_localizacoes_empresa ON produto_localizacoes(empresa_id);

COMMENT ON TABLE produto_localizacoes IS
  'Posições de estoque ocupadas por um produto. Fonte da verdade do estoque do WMS.';
COMMENT ON COLUMN produto_localizacoes.origem IS
  'bling: importado da API | wms: cadastrado pelo operador. O WMS não sobrescreve o que o operador definiu.';

-- ---------------------------------------------------------------------------
-- Movimentações: toda entrada e saída é registrada.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS estoque_movimentos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  integracao_id uuid REFERENCES integracao_bling(id) ON DELETE SET NULL,
  produto_id uuid NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
  localizacao_id uuid REFERENCES produto_localizacoes(id) ON DELETE SET NULL,
  deposito_id uuid REFERENCES depositos(id) ON DELETE SET NULL,
  /** 'entrada' | 'saida' | 'ajuste' | 'transferencia' | 'reserva' | 'liberacao'. */
  tipo text NOT NULL,
  /** Posição de origem (transferências). */
  localizacao_origem text,
  /** Posição de destino (transferências). */
  localizacao_destino text,
  quantidade numeric NOT NULL DEFAULT 0,
  /** Saldo depois do movimento — permite auditoria sem recalcular tudo. */
  saldo_resultante numeric,
  /** Documento que originou o movimento (NF, remessa ML, ordem de produção). */
  documento text,
  observacao text,
  /** De onde veio o registro: 'bling' (API) ou 'wms' (operação local). */
  origem text NOT NULL DEFAULT 'wms',
  /** Identificador do evento no sistema de origem, para não duplicar. */
  origem_id text,
  usuario_id uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_estoque_movimentos_produto ON estoque_movimentos(produto_id);
CREATE INDEX IF NOT EXISTS idx_estoque_movimentos_empresa ON estoque_movimentos(empresa_id);
CREATE INDEX IF NOT EXISTS idx_estoque_movimentos_data ON estoque_movimentos(criado_em DESC);
CREATE INDEX IF NOT EXISTS idx_estoque_movimentos_tipo ON estoque_movimentos(tipo);

-- Um evento do Bling não pode gerar dois movimentos.
CREATE UNIQUE INDEX IF NOT EXISTS idx_estoque_movimentos_origem
  ON estoque_movimentos(origem, origem_id)
  WHERE origem_id IS NOT NULL;

COMMENT ON TABLE estoque_movimentos IS
  'Histórico de entradas e saídas de estoque. Fonte da verdade da rastreabilidade.';

-- ---------------------------------------------------------------------------
-- Saldos por depósito: o que o Bling devolve em /estoques/saldos.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS produto_saldos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  integracao_id uuid REFERENCES integracao_bling(id) ON DELETE CASCADE,
  produto_id uuid NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
  deposito_id uuid REFERENCES depositos(id) ON DELETE SET NULL,
  /** Id do depósito no Bling (o nosso deposito_id pode não existir ainda). */
  deposito_bling_id integer,
  saldo_fisico numeric NOT NULL DEFAULT 0,
  saldo_virtual numeric NOT NULL DEFAULT 0,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_produto_saldos_unica
  ON produto_saldos(produto_id, coalesce(deposito_bling_id, -1));
CREATE INDEX IF NOT EXISTS idx_produto_saldos_produto ON produto_saldos(produto_id);
CREATE INDEX IF NOT EXISTS idx_produto_saldos_empresa ON produto_saldos(empresa_id);

COMMENT ON TABLE produto_saldos IS
  'Saldos por depósito, como o Bling devolve. O reservado é a diferença entre físico e virtual.';

-- ---------------------------------------------------------------------------
-- Múltiplas imagens: o Bling devolve todas as fotos do produto.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS produto_imagens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  produto_id uuid NOT NULL REFERENCES produtos(id) ON DELETE CASCADE,
  integracao_id uuid REFERENCES integracao_bling(id) ON DELETE CASCADE,
  url text NOT NULL,
  url_miniatura text,
  /** Ordem no Bling. */
  ordem integer NOT NULL DEFAULT 0,
  /** 'interna' (hospedada no Bling) | 'externa' (link do vendedor). */
  tipo text NOT NULL DEFAULT 'interna',
  /** Verdadeira na foto principal do produto. */
  principal boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_produto_imagens_unica ON produto_imagens(produto_id, url);
CREATE INDEX IF NOT EXISTS idx_produto_imagens_produto ON produto_imagens(produto_id);

-- ---------------------------------------------------------------------------
-- Migração dos dados existentes.
-- ---------------------------------------------------------------------------

-- Os produtos que já tinham uma localização viram a posição principal deles.
INSERT INTO produto_localizacoes (empresa_id, produto_id, integracao_id, localizacao, quantidade, quantidade_reservada, principal, origem)
SELECT p.empresa_id,
       p.id,
       p.integracao_id,
       p.localizacao_wms,
       COALESCE(p.saldo_fisico, 0),
       GREATEST(COALESCE(p.saldo_fisico, 0) - COALESCE(p.saldo_virtual, 0), 0),
       true,
       'bling'
FROM produtos p
WHERE p.localizacao_wms IS NOT NULL
  AND btrim(p.localizacao_wms) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM produto_localizacoes l
    WHERE l.produto_id = p.id AND l.localizacao = p.localizacao_wms
  );

-- O saldo total dos produtos vira um saldo agregado até a sincronização por
-- depósito eliminar a redundância.
INSERT INTO produto_saldos (empresa_id, integracao_id, produto_id, saldo_fisico, saldo_virtual)
SELECT p.empresa_id,
       p.integracao_id,
       p.id,
       COALESCE(p.saldo_fisico, 0),
       COALESCE(p.saldo_virtual, 0)
FROM produtos p
WHERE NOT EXISTS (
  SELECT 1 FROM produto_saldos s WHERE s.produto_id = p.id
);

-- ---------------------------------------------------------------------------
-- Colunas de apoio na listagem: expedite os filtros da tela de produtos.
-- ---------------------------------------------------------------------------

-- Um produto pode ter N MLBs; este campo guarda a lista para busca e para
-- mostrar na listagem. O detalhe mostra o detalhamento completo.
ALTER TABLE produtos
  ADD COLUMN IF NOT EXISTS mlb_ids text[] NOT NULL DEFAULT '{}';

-- Índice GIN para buscar por qualquer MLB do produto.
CREATE INDEX IF NOT EXISTS idx_produtos_mlb_ids ON produtos USING gin (mlb_ids);

-- Índice para o filtro de produtos sem localização.
CREATE INDEX IF NOT EXISTS idx_produtos_sem_localizacao
  ON produtos (empresa_id)
  WHERE localizacao_wms IS NULL OR btrim(localizacao_wms) = '';

-- Índices para ordenação por nome e por código.
CREATE INDEX IF NOT EXISTS idx_produtos_empresa_nome ON produtos (empresa_id, nome);
CREATE INDEX IF NOT EXISTS idx_produtos_empresa_codigo ON produtos (empresa_id, codigo);

-- Índice para o filtro de estoque disponível.
CREATE INDEX IF NOT EXISTS idx_produtos_saldo ON produtos (empresa_id, saldo_fisico, saldo_virtual);
