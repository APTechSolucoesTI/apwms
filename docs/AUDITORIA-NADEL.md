# Auditoria e recuperação do NADEL WMS

A operação inicial é a preparação de remessas Full. O fluxograma S4-F1 estabelece a ordem de separação, conferência, emissão no Full, embalagem e etiquetagem. O financeiro lança o estoque com base na nota fiscal. O fluxograma E8-F1 de retirada é um fluxo diferente, em revisão.

## Diagnóstico e decisões

| Área | Evidência no código original | Tratamento |
|---|---|---|
| Sincronização Bling | Repetição agendada chamava a carga completa. A reserva de requisições estava na memória do worker, e o cliente repetia 429 em série. O diagnóstico renovava OAuth e retornava o corpo da resposta. | Cadência Redis compartilhada pela conta e pausa conforme a resposta do Bling. Após a carga inicial, webhooks e consultas pontuais mantêm o catálogo atualizado. OAuth exige state de uso único. O teste de conexão retorna status resumido. |
| Webhook Bling | Configuração ativa de qualquer conexão podia ser usada. Em casos sem segredo, a validação era ignorada. A fila podia falhar depois do registro e mesmo assim responder sucesso. O worker aplicava valores resumidos diretamente. | Validação do HMAC do corpo bruto pela configuração e conta corretas. Reenvio pode reenfileirar o mesmo evento após falha transitória. Processamento solicita o registro atualizado e consolida notificações repetidas do mesmo produto. |
| Catálogo | A listagem resumida não traz os dados do detalhe. A gravação da localização usava um alvo de conflito incompatível com o índice e engolia a falha. Regravar composição podia apagar componentes antes de validar a substituição. A consulta de anúncio não passava a loja. | Detalhe oficial do produto, persistência transacional do catálogo e proteção dos dados de localização do WMS. Consulta de anúncio inclui os parâmetros da loja. A unicidade dos vínculos é por empresa e conexão. |
| Full e documentos | A implementação tratava operações de estoque FBM e anúncios do vendedor como remessas planejadas. Reimportar apagava itens existentes. O worker tentava rotas candidatas de etiquetas. | Retirada dos disparos especulativos e do cadastro manual. Os registros e o progresso existentes permanecem. A entrada automática requer o recurso de descoberta de remessas do próprio Seller Center. |
| Separação | As rotas aceitavam o UUID sem verificar a remessa da empresa. Alterações concorrentes podiam perder incrementos ou aceitar excesso. A conferência podia disparar baixa externa antes da NF. | Empresa validada no backend. A remessa é bloqueada durante mutações concorrentes. Conferência e retomada da operação verificam os itens e a NF nas transições aplicáveis. Jobs legados de baixa são encerrados sem alterar o Bling. |
| Interface e coletor | O dashboard usa um recorte de remessas recentes para alguns totais. Há telas de produtos e coletor, com validação incompleta do BIN e regras operacionais. O repositório ainda não tinha projeto Android. | A recuperação preserva Fastify, PostgreSQL, Vite e TanStack Router. O APMail local usa a mesma base de frontend e disponibiliza um padrão de navegação e tabela configurável para a próxima revisão visual. |

## Contratos externos confirmados

- Bling V3 usa a base https://api.bling.com.br/Api/v3. A carga consulta `GET /produtos` e `GET /produtos/{idProduto}`. A reconciliação usa `dataAlteracaoInicial` e `dataAlteracaoFinal`. Estruturas, saldos, depósitos e canais têm recursos próprios. O detalhe de anúncio precisa de `tipoIntegracao` e `idLoja`. [Referência oficial do Bling](https://developer.bling.com.br/referencia)
- O Bling publica o limite por conta de 3 requisições por segundo e 120 mil por dia, além dos limites por IP. API e worker do WMS compartilham no Redis o intervalo de 600 ms entre reservas e de 4 segundos para chamadas de token. Em um `429`, o WMS respeita o `Retry-After` e registra se o Bling identificou o período. A rotina padrão é carga inicial, webhooks e consultas pontuais. [Limites do Bling](https://developer.bling.com.br/limites)
- Configure os tópicos de produto e estoque para cada aplicativo Bling. Use o endpoint do WMS `/api/webhooks/bling` e a configuração ativa da respectiva conexão. O recebimento exige a assinatura do Bling e retorna 202 depois do encaminhamento. [Webhooks do Bling](https://developer.bling.com.br/webhooks)
- No Mercado Livre, `fbm_stock_operations` indica operações de estoque, incluindo recepção. A aplicação registra a notificação em `/api/webhooks/ml` para a conta configurada. A notificação não confirma planejamento de remessa, coleta ou ajuste local. [Notificações](https://developers.mercadolivre.com.br/produto-receba-notificacoes) · [Envios Full](https://developers.mercadolivre.com.br/envios-fulfillment)
- O Seller Center é a origem documentada do planejamento, das etiquetas de preparação e do agendamento. A API fiscal do Mercado Livre documenta notas emitidas pelo próprio emissor, com tipo fiscal inbound quando disponível para o seller. [Notas fiscais](https://developers.mercadolivre.com.br/pt_br/obtendo-nota-fiscal) · [Tipos fiscais do Full](https://developers.mercadolivre.com.br/pt_br/tabela-de-processos-fulfillment)

## Arquitetura e liberação gradual

O Nginx serve a aplicação web e encaminha API e Socket.IO para o Fastify. O PostgreSQL mantém catálogo, endereçamento, histórico e progresso operacional. O Redis coordena filas BullMQ, deduplicação, cadência de chamadas e notificações. O worker copia fotos raster da CDN autorizada para o volume compartilhado com a API. No Docker Compose, o processo de migrations termina antes de a API e o worker iniciarem.

O controle de tráfego do APBling está no PostgreSQL da própria aplicação e reserva intervalos de 400 ms por empresa. O WMS reserva as suas requisições no próprio Redis. A operação da Nadel reserva das 18h às 19h para a sincronização do APBling. Faça cargas completas do WMS fora dessa faixa. Se o Bling limitar a carga, retome depois da pausa. O catálogo conserva os detalhes já processados.

As novidades de interface devem usar os tokens e componentes da suíte, manter foco e navegação por teclado, e validar a experiência separadamente em desktop, tablet e coletor. Medir progresso sobre o conjunto completo da operação; usar o recorte de remessas recentes para a lista recente.

## Limite da integração automática do Full

A remessa deve chegar ao WMS no momento em que for criada no Seller Center da Nadel. A documentação brasileira consultada descreve recomendações de reposição, estoque, recepção e documentos fiscais. O feed de operações indica eventos de estoque e a recepção ocorre depois da preparação. A documentação Global Selling também expõe a criação para Fulfillment China e a consulta de um processo criado por aquela API, com restrição de elegibilidade. Nenhuma dessas interfaces comprovou a listagem de remessas brasileiras criadas previamente no Seller Center. [Reposição](https://developers.mercadolivre.com.br/pt_br/planejamento-de-reposicao-para-fulfilment) · [Inbound Global Selling](https://global-selling.mercadolibre.com/devsite/fulfilment-inbound-creation)

A validação que falta é obter do Mercado Livre o contrato aplicável ao aplicativo e à conta brasileira da Nadel: descoberta/listagem pré-coleta ou tópico de criação, escopos, itens, alterações, ambiente de homologação e exemplos. O [Suporte para integradores](https://developers.mercadolivre.com.br/pt_br/suporte-para-integradores) é o canal oficial. O critério de aceite deve ser observado com uma remessa real autorizada criada no Seller Center.

## Sequência de implementação e aceite

1. Recuperação técnica. Verificar a origem das requisições excessivas, testar HMAC, repetição, limite de conta, OAuth, integridade de remessa e reinicialização em ambiente isolado.
2. Estoque físico. Conferir os códigos reais da Nadel, estabelecer hierarquia e BIN com referência estável às etiquetas legadas, distinguir saldos externos de saldos físicos validados. Evoluir a listagem, o detalhe e a consulta de inconsistências.
3. Full. Validar permissões da conta do vendedor, persistir referências oficiais separadas dos estados internos, conciliar a recepção confirmada e os documentos acessíveis. Critério de aceite: a remessa criada no Seller Center deve aparecer no WMS antes da coleta, sem duplicidade de operação e com seus itens.
4. Operação. Persistir etapas, leituras idempotentes, divergências, pausa, retomada e conferência. Aplicar regras por produto e composição. Ordenar por sequência de coleta e considerar caminhos mínimos quando houver topologia real.
5. Aceite. Testar concorrência, reinício e perda de conexão. Validar a origem de fotos, localizações e vínculos comerciais com consultas autorizadas. Concluir a instalação APK e a leitura no coletor físico, com documentação de deploy e operação.
