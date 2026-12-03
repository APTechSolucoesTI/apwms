# WMS Nadel — Operação do fluxo Full

O fluxograma S4-F1 orienta a preparação de estoque para o Centro de Distribuição do Mercado Livre. Felipe cria a remessa de abastecimento no Seller Center. O objetivo é que o WMS receba automaticamente essa remessa e seus itens antes da separação.

## Situação do Full

A entrada automática está pendente da identificação do recurso oficial disponível ao aplicativo da Nadel. As notificações de operações do Full informam, entre outros eventos, a recepção de estoque. O WMS registra essas notificações separadamente das remessas internas. Considere o fluxo completo pronto depois de observar uma remessa real criada no Seller Center chegar ao WMS antes da coleta. [Diagnóstico do Full](AUDITORIA-NADEL.md)

As remessas já registradas permanecem disponíveis. As etiquetas oficiais de preparação e volume vêm do Seller Center. Os arquivos históricos registrados no WMS são acessíveis aos membros da empresa responsável pela remessa.

## Processo operacional

1. Felipe cria o envio de abastecimento no Seller Center.
2. O operador segue a lista de separação do WMS quando a remessa estiver disponível.
3. Registre as divergências e corrija as quantidades antes de liberar a conferência. O WMS verifica quantidades e registra as alterações no backend.
4. Após a conferência, registre a referência da NF emitida no Full para concluir a etapa operacional.
5. Prepare e identifique os volumes seguindo o fluxograma S4-F1. Entregue a NF ao financeiro, que lança o estoque conforme o procedimento da Nadel.

### Coletor

Abra **Coletor**, selecione a remessa e siga o endereço exibido. Use o leitor no modo teclado, ou digite o código e confirme. O coletor mantém o item aberto enquanto houver quantidade pendente. Kits pedem a conferência de cada componente. Itens por medida aceitam vírgula decimal e registram a observação junto da conferência.

Use **Pausar** para retornar à fila. A próxima abertura carrega as quantidades registradas. Ao perder a resposta de uma gravação, consulte o progresso antes de repetir a leitura.

## Catálogo e estoque físico

- Em **Estoque físico → Locais de estoque**, cadastre galpões, áreas ou corredores com os tipos e a profundidade usados pela Nadel.
- Em **Estoque físico → BINS**, associe o BIN ao local, informe seu código, ordem de coleta e o identificador da etiqueta existente. O botão de impressão gera o QR Code desse identificador ou do código do BIN.
- Em **Produtos → Estoque e localização**, selecione um BIN já cadastrado. Use **Vincular BIN** em uma posição legada para preservar o endereço e seus dados.
- O detalhe do produto mostra a referência atual do Bling separadamente das posições do WMS. Confirme o saldo físico no WMS antes de usar uma quantidade legada como disponibilidade por BIN.
- A carga do catálogo grava as fotos da CDN do Bling no volume do WMS. Assim que a cópia é gravada, o produto e a galeria passam a usar o arquivo local. Se uma foto estiver indisponível no Bling, uma consulta pontual ao produto pode obter uma referência atualizada.
- Em **Produtos**, o catálogo Operacional usa os registros vinculados à conta de origem. Em 3 de dezembro de 2026, foram removidas 6.186 cópias legadas da Nadel com o mesmo ID Bling e SKU, após verificar o backup e a ausência de vínculos operacionais. A ação ficou registrada na auditoria.
- Os saldos físico e virtual informados pelo Bling são exibidos separadamente. O saldo virtual representa o disponível após reservas no Bling.

## Sincronização do Bling

Com a conexão configurada, habilite `BLING_REQUESTS_ENABLED=true`. Use **Sincronizar** para a carga inicial de uma conexão. A carga guarda o progresso para retomar se for interrompida. Depois dela, os webhooks atualizam o cadastro conforme as alterações no Bling. O endereço físico e as regras de separação cadastrados no WMS continuam independentes.

O padrão `WORKER_SYNC_EVERY_SECONDS=0` deixa a verificação incremental desligada. Na Nadel, o intervalo de 3.600 segundos consulta uma página de até 25 produtos alterados na janela de recuperação. A próxima execução retoma da página ou do horário salvos, inclusive após reinício. Produtos já verificados depois da janela dispensam nova consulta de detalhe. A exclusão definitiva depende do evento do Bling ou de uma consulta pontual ao ID, pois o produto deixa de aparecer na listagem.

API e workers compartilham no Redis a cadência de até duas reservas em um segundo para o WMS. Chamadas de token têm intervalo mínimo de quatro segundos. Um `429` pausa as chamadas e respeita o `Retry-After` quando enviado. Se o retorno não identificar o período afetado, a pausa vale para todas as contas do WMS. Na Nadel, faça cargas completas fora da janela de sincronização do APBling, das 18h às 19h. [Limites do Bling](https://developer.bling.com.br/limites)

### OAuth e webhooks

1. Use a central de integrações para cadastrar o Client ID e o Client Secret de cada aplicativo Bling.
2. Configure em cada aplicativo a URL de retorno `https://<domínio>/api/integrations/bling/callback`.
3. Em **Webhooks**, configure o servidor em `https://<domínio>/api/webhooks/bling`. Selecione Produto e Estoque com os escopos da conta. O Bling ativa os eventos de Estoque Virtual junto com os de Estoque.
4. No WMS, ative a configuração de webhook na conexão correspondente. A aplicação usa o segredo do aplicativo para conferir a assinatura do corpo recebido. [Webhooks do Bling](https://developer.bling.com.br/webhooks)

A conexão precisa estar associada à identidade de uma conta Bling para compartilhar a cota. A central mostra o resultado da autenticação e da consulta de produtos.

O WMS trata criação, alteração e exclusão de produtos, os três eventos de estoque físico e alterações de estoque virtual. Eventos de fornecedor atualizam o cadastro quando o produto pode ser identificado pelo conteúdo ou pelo histórico do vínculo. O recebimento assinado é persistido antes da confirmação ao Bling. Uma varredura interna recupera os eventos ainda pendentes, com até três tentativas de aplicação.

## Validação e publicação

Use PostgreSQL e Redis isolados para testar assinatura, repetição de eventos, retomada, saldos e concorrência. Antes de publicar o fluxo completo, confirme a entrada automática de uma remessa e valide a leitura no coletor físico. Consulte a configuração do Dokploy no [README](../README.md).
