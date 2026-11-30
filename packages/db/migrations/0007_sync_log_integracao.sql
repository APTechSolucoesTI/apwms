-- O log de sincronização passa a registrar de qual conexão Bling veio o
-- trabalho. Com várias unidades (Nadel CNC, Pneumática, Ferramentas) na mesma
-- empresa do WMS, o log precisa dizer qual delas sincronizou.
ALTER TABLE sincronizacao_log
  ADD COLUMN IF NOT EXISTS integracao_id uuid REFERENCES integracao_bling(id) ON DELETE SET NULL;

COMMENT ON COLUMN sincronizacao_log.integracao_id IS
  'Conexão Bling que originou a sincronização (multi-unidade).';

CREATE INDEX IF NOT EXISTS idx_sync_log_integracao ON sincronizacao_log(integracao_id);
