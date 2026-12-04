CREATE TABLE impressoras_full (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  nome text NOT NULL CHECK (length(btrim(nome)) BETWEEN 1 AND 80),
  modo text NOT NULL CHECK (modo IN ('rede', 'windows')),
  destino text NOT NULL CHECK (length(btrim(destino)) BETWEEN 1 AND 180),
  token_hash text NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  ativa boolean NOT NULL DEFAULT true,
  padrao boolean NOT NULL DEFAULT false,
  agente_visto_em timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT impressoras_full_empresa_id_uniq UNIQUE (empresa_id, id),
  CONSTRAINT impressoras_full_padrao_ativa CHECK (NOT padrao OR ativa)
);

CREATE UNIQUE INDEX impressoras_full_padrao_empresa
  ON impressoras_full (empresa_id) WHERE padrao;

CREATE UNIQUE INDEX remessas_full_empresa_id_uniq
  ON remessas_full (empresa_id, id);

CREATE TABLE impressoes_full (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  impressora_id uuid NOT NULL,
  remessa_id uuid,
  reimpressao_de uuid,
  solicitante_id uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  operacao_id uuid NOT NULL,
  pedido_hash text NOT NULL CHECK (length(pedido_hash) = 64),
  recebimento_id uuid,
  quantidade integer NOT NULL CHECK (quantidade > 0),
  zpl text NOT NULL,
  status text NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente', 'despachando', 'enviado', 'falhou', 'indeterminado')),
  criado_em timestamptz NOT NULL DEFAULT now(),
  despachado_em timestamptz,
  finalizado_em timestamptz,
  erro text,
  CONSTRAINT impressoes_full_empresa_id_uniq UNIQUE (empresa_id, id),
  CONSTRAINT impressoes_full_operacao_uniq UNIQUE (empresa_id, operacao_id),
  CONSTRAINT impressoes_full_impressora_fk FOREIGN KEY (empresa_id, impressora_id)
    REFERENCES impressoras_full (empresa_id, id),
  CONSTRAINT impressoes_full_remessa_fk FOREIGN KEY (empresa_id, remessa_id)
    REFERENCES remessas_full (empresa_id, id),
  CONSTRAINT impressoes_full_reimpressao_fk FOREIGN KEY (empresa_id, reimpressao_de)
    REFERENCES impressoes_full (empresa_id, id),
  CONSTRAINT impressoes_full_reimpressao_remessa CHECK (reimpressao_de IS NULL OR remessa_id IS NOT NULL)
);

CREATE INDEX impressoes_full_por_remessa
  ON impressoes_full (empresa_id, remessa_id, criado_em DESC);

CREATE INDEX impressoes_full_por_impressora
  ON impressoes_full (empresa_id, impressora_id, status, criado_em);
