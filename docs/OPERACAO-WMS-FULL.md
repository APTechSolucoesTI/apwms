# WMS Nadel — Operação do fluxo Full

O fluxograma S4-F1 orienta a preparação de estoque para o Centro de Distribuição do Mercado Livre. Crie o abastecimento no Seller Center e use o arquivo oficial de etiquetas de produto para abrir a mesma remessa no WMS.

## Importação e impressão

O administrador seleciona a empresa e abre **Remessas Full → Nova remessa**. Anexe o TXT ou ZPL original de etiquetas de produto. A prévia usa o SKU para localizar o produto no catálogo da empresa e apresenta a quantidade do comando `^PQ`, o código da etiqueta e os endereços. A confirmação exige uma associação válida no catálogo, uma composição válida para kits e endereços de coleta. A quantidade solicitada vem do arquivo e é conferida na separação, sem exigir contagem prévia no cadastro do produto. A importação conserva os bytes do arquivo. Se houver outra remessa com o mesmo arquivo ou número de envio, a criação de uma nova exige confirmação e justificativa registrada na auditoria.

O detalhe da remessa permite selecionar etiquetas de produto para enviar à impressora da empresa e baixar o arquivo original. As etiquetas de volume continuam disponíveis no Seller Center quando a preparação dos volumes é concluída. As notificações do Mercado Livre continuam registrando operações de estoque, como recepção no CD. [Diagnóstico do Full](AUDITORIA-NADEL.md)

## Processo operacional

1. Felipe cria o envio de abastecimento no Seller Center e importa o arquivo de etiquetas de produto no WMS.
2. O operador abre a remessa no coletor, segue o endereço e registra primeiro as unidades separadas e depois as conferidas.
3. Registre as divergências e corrija as quantidades antes de finalizar. O WMS valida a etiqueta, a quantidade e o estágio da leitura no servidor.
4. Após a conferência, registre a referência da NF emitida no Full para concluir a etapa operacional.
5. Prepare e identifique os volumes seguindo o fluxograma S4-F1. Entregue a NF ao financeiro, que lança o estoque conforme o procedimento da Nadel.

### Coletor

Abra **Coletor**, confira a empresa ativa no cabeçalho e selecione a remessa. Use o leitor no modo teclado com sufixo Enter ou Tab. A tela distingue o código da etiqueta Full, o SKU e o EAN. Kits pedem a conferência de cada componente. Quantidades do ZPL representam unidades comerciais do anúncio. Remessas históricas por medida continuam aceitando vírgula decimal.

Use **Pausar** para retornar à fila. A próxima abertura carrega as quantidades registradas. A repetição da mesma requisição mantém a leitura original, enquanto uma nova leitura legítima do mesmo código conta outra unidade. O coletor permite registrar a NF e o administrador da empresa pode concluir a remessa.

## Empresas

O seletor no cabeçalho mostra apenas empresas ativas vinculadas ao usuário. Administradores gerenciam empresas, usuários e papéis em **Configurações → Empresas**. A migração mantém o tenant original da Nadel CNC e cadastra ND Pneumática e Nadel Ferramentas para configuração independente. Cada empresa tem seu catálogo, seus endereços, suas credenciais e suas impressoras.

## Catálogo e estoque físico

- Em **Localizações → Locais de estoque**, cadastre galpões, áreas ou corredores com os tipos e a profundidade usados pela Nadel.
- Em **Localizações**, consulte os endereços importados, abra os produtos vinculados e encontre os produtos ativos sem localização. Para cadastrar um endereço adicional, informe o identificador da etiqueta existente, o local, a ordem de coleta e a capacidade.
- O grupo **Importadas do Bling** reúne endereços novos da sincronização. A mesma referência usa uma única localização dentro da empresa. Endereços existentes são reaproveitados e a importação preserva os saldos físicos, reservas e vínculos manuais.
- Em **Produtos → Estoque e localização**, adicione localizações complementares ou informe a contagem física de cada uma. O Bling pode sugerir a primeira posição de um produto que nunca teve endereço operacional. Depois do primeiro vínculo, o WMS é a fonte dos endereços físicos. Mudanças no Bling atualizam apenas a referência externa, inclusive após a remoção manual de todas as posições.
- Cada posição tem seu próprio saldo. Uma referência do Bling por si só aparece com saldo físico a conferir. O coletor mostra as localizações em ordem de coleta e exibe separadamente as posições dos componentes de um kit.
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

Use PostgreSQL e Redis isolados para testar importação, assinatura, repetição de eventos, retomada, saldos e concorrência. Valide a impressão em uma Zebra de teste e a leitura no coletor físico antes de usar os equipamentos na operação diária. Consulte a configuração do Dokploy no [README](../README.md).
