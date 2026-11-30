# WMS Nadel — Operação do Fluxo Full

Guia de operação para o processo de separação e envio de estoque ao Centro de Distribuição do Mercado Livre.

---

## 1. Visão geral

O WMS substitui o trabalho manual no portal do Mercado Livre. A "lista de separação" **existe apenas dentro do WMS**, e o pessoal da produção segue um wizard no coletor.

```
Felipe agenda o Full
        ↓
Importa a remessa no WMS (a lista aparece aqui)
        ↓
Wizard no coletor: separa item a item, confere, apita kits
        ↓
Conferência automática (só libera se as quantidades baterem)
        ↓
Registra a NF do ML → Motley
        ↓
Etiquetas de volume baixadas e impressas pelo painel
        ↓
Financeiro lança o estoque
```

---

## 2. Configuração inicial

### 2.1 Variáveis de ambiente

Copie `.env.example` para `.env` e preencha:

| Variável | Para quê |
|----------|----------|
| `SESSION_SECRET` | Assina o cookie de sessão (32 bytes em base64) |
| `CREDENTIALS_ENCRYPTION_KEY` | Criptografa tokens OAuth (32 bytes em base64) |
| `WEBHOOK_BASE_URL` | URL pública que o Bling e o ML chamam |
| `APP_URL` | URL pública da aplicação |

> **As credenciais do Bling e do Mercado Livre NÃO ficam no `.env`.** O Client ID e o
> Client Secret de cada aplicativo são informados na tela **Configurações → Integrações**
> e gravados criptografados no banco. A URL de redirecionamento de cada provedor é
> derivada de `APP_URL` automaticamente.

Gere os segredos com:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

### 2.2 Aplicativo Bling

1. Cadastre o aplicativo em https://developer.bling.com.br/ ("Publicando um aplicativo").
2. Informe a URL de redirecionamento: `https://<seu-dominio>/api/integrations/bling/callback`.
3. Solicite os escopos de **Produtos** e **Estoque** (e o de Anúncios, se for usar o vínculo MLB).
4. Em **Webhooks**, cadastre o servidor:
   - URL: `https://<seu-dominio>/api/webhooks/bling`
   - Recursos: `product`, `stock`, `virtual_stock`
   - Ações: created, updated, deleted
5. Use o mesmo `client_secret` no campo **segredo** do webhook no WMS (tela Configurações → Integrações) — é ele que valida o HMAC.

> O Bling não expõe rota REST para cadastrar webhook: o registro é feito no painel do aplicativo.

### 2.3 Conectando a conta (dentro do WMS)

Na tela **Configurações → Integrações**, preencha o Client ID e o Client Secret do
aplicativo Bling e clique em **Conectar Bling**. Você é redirecionado ao Bling, autoriza e
volta ao WMS. O callback:

1. troca o código por tokens em `https://api.bling.com.br/Api/v3/oauth/token`
   (Basic Auth `client_id:client_secret` no cabeçalho `Authorization`);
2. guarda os tokens criptografados no banco;
3. dispara a sincronização de produtos, kits, estoque e anúncios MLB automaticamente.

> **Atenção às URLs do Bling:** a autorização é em `www.bling.com.br/Api/v3/oauth/authorize`
> mas a troca do token é em `api.bling.com.br/Api/v3/oauth/token`. São hosts diferentes.

A mesma tela mostra, em tempo real:

- **Autorizado** (verde) — existe access_token válido;
- **Autorização pendente** (amarelo) — as credenciais foram salvas, mas a conta ainda não
  foi autorizada no Bling; clique em **Reconectar**;
- **Não conectado** (vermelho) — nenhuma credencial salva.

O botão **Diagnosticar** chama a API do Bling com o token atual e mostra o status HTTP e a
resposta de cada chamada (dados da empresa e listagem de produtos), incluindo a tentativa de
renovação do token quando ele expirou. É o caminho para descobrir por que a sincronização
não traz produtos.

O botão **Sincronizar Bling** repete a importação a qualquer momento.

### 2.4 Aplicativo Mercado Livre

1. Cadastre o aplicativo em https://developers.mercadolivre.com.br/ ("Gestão de aplicações").
2. URL de redirecionamento: `https://<seu-dominio>/api/integrations/ml/callback`.
3. Conceda as permissões de estoque/Fulfillment do vendedor.
4. Cadastre o webhook de operações de estoque (tópico `fbm_stock_operations` ou equivalente) apontando para `https://<seu-dominio>/api/webhooks/ml`.

### 2.5 Primeiro acesso

1. Suba a aplicação (`docker compose up -d --build` ou `pnpm dev`).
2. Aplique as migrations e o seed: `pnpm db:migrate` e `pnpm --filter @wms/db seed`.
3. Entre em Configurações → Integrações, conecte o Bling e o ML e cadastre os webhooks.
4. Confira no Dashboard se o Bling aparece como "Conectado" e se os produtos chegaram.

---

## 3. Catálogo e localização (a localização forte do WMS)

O Bling guarda **uma** localização por produto. No WMS a localização é a fonte da verdade:

- Ao sincronizar, o WMS importa `produtos.estoque.localizacao` do Bling como ponto de partida.
- Em Produtos → detalhe do produto, edite **Localização no WMS** (ex.: `A-01-02`).
- O modo de separação também é configurável por produto:
  - **Unidade** — pega o item na bin e confirma a quantidade.
  - **Kit (composição)** — apita a caixa do kit e exige conferir cada componente (detectado automaticamente quando o Bling marca `formato = E`).
  - **Por medida** — o coletor pede a metragem e o motivo (ex.: mangueira cortada).

---

## 4. Mapeamento SKU ↔ MLB

Um mesmo produto pode ter vários anúncios no Mercado Livre (MLBs diferentes). O WMS resolve essa diferenciação:

- A sincronização do Bling lê `/anuncios?tipoIntegracao=MercadoLivre` e o detalhe de cada anúncio, gravando em `mlb_sku_map` o par **MLB ↔ SKU do Bling**.
- Ao importar uma remessa do ML, cada item é resolvido por MLB para achar o SKU, o bin e a foto do produto.
- Se o item da remessa não tiver correspondência, ele aparece sem SKU e sem bin — sinal de que o vínculo precisa ser revisado.

---

## 5. Importar e separar uma remessa

1. **Full → Importar do ML**: o WMS busca as remessas do vendedor e cria as remessas locais com itens, volumes e etiquetas.
2. **Full → detalhe da remessa**: veja a lista de itens (SKU, MLB, título, EAN, quantidades, bin) e baixe as etiquetas de volume.
3. **Coletor**: escolha a remessa e siga o wizard:
   - Verde = conferiu; vermelho = errou a etiqueta.
   - **Voltar** desfaz o último passo sem cancelar a remessa.
   - Kits abrem a lista de componentes, um a um.
   - Produtos por medida pedem metragem e justificativa.
4. **Conferência final**: o WMS só libera quando `qtd_coletada == qtd_confirmada` em **todos** os itens. Havendo divergência, a remessa volta para "Separando".
5. **NF**: registre o número da NF gerada no Mercado Livre. É obrigatória — sem ela a remessa não conclui.

---

## 6. Controles obrigatórios (herdados do fluxograma)

| Controle | Onde é garantido |
|----------|------------------|
| Conferir a lista antes de emitir a nota | Conferência final bloqueia a liberação |
| Nunca usar caixa de fornecedor na embalagem individual nem na master | Checklist da pré-embalagem no coletor |
| Etiqueta Full sobre o código de barras NADEL | Passo do coletor "colar etiqueta Full" |
| NF entregue ao financeiro antes de concluir | `concluir` exige `nf_numero` preenchido |

---

## 7. Publicação no Dokploy

1. `docker compose up -d --build` no Dokploy, com as variáveis de `.env` preenchidas.
2. O serviço `migrate` aplica as migrations antes da API subir (com lock e checksum; migrations aplicadas não podem ser editadas).
3. O serviço `web` (nginx) recebe o tráfego na porta 80 e faz proxy de `/api` e `/socket.io` para a API.
4. `WEBHOOK_BASE_URL` e `APP_URL` precisam apontar para o domínio público — é essa URL que o Bling e o ML chamam.
5. Commit e push são feitos por você; o assistente não publica.

---

## 8. Diagnóstico

| Sintoma | Causa provável | O que fazer |
|---------|----------------|-------------|
| Webhook do Bling retorna 401 | Segredo divergente | O segredo do WMS precisa ser o `client_secret` do aplicativo Bling |
| Sincronização termina com 0 produtos e erros "value out of range for type integer" | Coluna `produtos.id_bling` com tipo insuficiente | Aplicar a migration `0005_id_bling_bigint.sql` (o Bling usa IDs de 11 dígitos) |
| Webhook responde 2xx mas nada muda | Evento já processado ou fila parada | Verificar a fila `wms-webhook-bling` no Redis |
| Erro 403 na sincronização | Escopo insuficiente no aplicativo Bling | Revisar escopos e reautorizar |
| Item da remessa sem bin | Vínculo MLB↔SKU ausente | Conferir `/produtos/lojas` e anúncios no Bling |
| Remessa não conclui | NF não registrada ou itens divergentes | Registrar a NF e reexecutar a conferência final |
| Etiquetas não baixam | Rota de etiquetas do ML diferente da esperada | Ajustar `ROTAS_ETIQUETAS` em `apps/worker/src/handlers/imprimir-etiquetas.ts` |
