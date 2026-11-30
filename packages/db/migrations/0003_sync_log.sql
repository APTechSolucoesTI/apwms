CREATE TABLE sincronizacao_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  provedor text NOT NULL,
  tipo text NOT NULL,
  status text NOT NULL DEFAULT 'processando',
  total_encontrado integer DEFAULT 0,
  total_sincronizado integer DEFAULT 0,
  total_erro integer DEFAULT 0,
  detalhes jsonb NOT NULL DEFAULT '{}',
  erro text,
  iniciado_em timestamptz NOT NULL DEFAULT now(),
  finalizado_em timestamptz,
  duracao_ms integer
);

CREATE INDEX idx_sincronizacao_log_empresa_provedor ON sincronizacao_log(empresa_id, provedor);
CREATE INDEX idx_sincronizacao_log_iniciado_em ON sincronizacao_log(iniciado_em);

COMMENT ON TABLE sincronizacao_log IS 'Log de execuções de sincronização de integrações (Bling, Mercado Livre).';
COMMENT ON COLUMN sincronizacao_log.status IS 'processando | concluido | erro';
COMMENT ON COLUMN sincronizacao_log.tipo IS 'produtos | estoque | estruturas | anuncios | remessas | etiquetas | tudo';
