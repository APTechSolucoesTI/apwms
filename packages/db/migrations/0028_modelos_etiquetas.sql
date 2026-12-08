CREATE TABLE modelos_etiquetas (
  empresa_id uuid NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('produto', 'localizacao', 'full')),
  largura_mm smallint NOT NULL CHECK (largura_mm BETWEEN 35 AND 150),
  altura_mm smallint NOT NULL CHECK (altura_mm BETWEEN 20 AND 150),
  dpi smallint NOT NULL CHECK (dpi IN (203, 300)),
  simbologia text NOT NULL DEFAULT 'qr' CHECK (simbologia IN ('qr', 'code128')),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (empresa_id, tipo)
);

-- A API do WMS autentica o usuário e aplica o escopo da empresa. Conexões
-- diretas sem o papel proprietário não têm acesso aos modelos.
ALTER TABLE modelos_etiquetas ENABLE ROW LEVEL SECURITY;
