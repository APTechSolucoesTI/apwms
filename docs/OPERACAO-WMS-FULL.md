# WMS Nadel — Operação do fluxo Full

O fluxograma S4-F1 orienta a preparação de estoque para o Centro de Distribuição do Mercado Livre. Crie o abastecimento no Seller Center e use o arquivo oficial de etiquetas de produto para abrir a mesma remessa no WMS.

## Importação e impressão

O administrador seleciona a empresa e abre **Remessas Full → Nova remessa**. Anexe o TXT ou ZPL original de etiquetas de produto. A prévia usa o SKU para localizar o produto no catálogo da empresa e apresenta a quantidade do comando `^PQ`, o código da etiqueta e os endereços. A confirmação exige uma associação válida no catálogo, uma composição válida para kits e endereços de coleta. A quantidade solicitada vem do arquivo e é conferida na separação, sem exigir contagem prévia no cadastro do produto. A importação conserva os bytes do arquivo. Se houver outra remessa com o mesmo arquivo ou número de envio, a criação de uma nova exige confirmação e justificativa registrada na auditoria.

Em **Produtos** e **Localizações**, selecione uma etiqueta ou monte um lote. O WMS gera o ZPL com o modelo da empresa, mostra a prévia e envia a mesma imagem, dimensionada em milímetros, à janela de impressão do navegador. Escolha a impressora instalada e a mídia correspondente, com escala de 100% e sem margens ou cabeçalhos. O administrador pode salvar o modelo de 203 ou 300 dpi. QR Code usa a identificação interna do produto. Use Code 128 para leitores lineares quando o SKU identifica um único produto e cabe no tamanho configurado.

No detalhe da remessa, selecione os blocos oficiais a imprimir ou baixe o ZPL original. Quando o arquivo declara tamanho em pontos, use a resolução original para convertê-lo em milímetros. Use o arquivo ZPL ou a fila direta já configurada quando o driver ou a prévia não suportar o formato. As etiquetas de volume continuam no Seller Center. [Diagnóstico do Full](AUDITORIA-NADEL.md)

## Processo operacional

1. Felipe cria o envio de abastecimento no Seller Center e importa o arquivo de etiquetas de produto no WMS.
2. O operador abre a remessa no coletor. Na separação, valida o endereço de coleta e o código do produto. Na conferência, faz uma nova leitura do produto. Em kits, segue as instruções de endereço e leitura por componente.
3. Registre as divergências e corrija as quantidades antes de finalizar. O WMS valida a etiqueta, a quantidade e o estágio da leitura no servidor.
4. Após a conferência, registre a referência da NF emitida no Full para concluir a etapa operacional.
5. Prepare e identifique os volumes seguindo o fluxograma S4-F1. Entregue a NF ao financeiro, que lança o estoque conforme o procedimento da Nadel.

### Coletor

Abra **Coletor → Remessas Full**, confira a empresa ativa no cabeçalho e selecione a remessa. Use o leitor no modo teclado com sufixo Enter ou Tab. A tela indica o código de endereço ou produto esperado e sinaliza cada leitura com som e retorno visual. Quantidades do ZPL representam unidades comerciais do anúncio. Remessas históricas por medida continuam aceitando vírgula decimal depois da leitura do produto.

Use **Pausar** para retornar à fila. A próxima abertura carrega as quantidades registradas. A repetição da mesma requisição mantém a leitura original, enquanto uma nova leitura do mesmo SKU pode contar outra unidade. O coletor permite registrar a NF e o administrador da empresa pode concluir a remessa. O lançamento vinculado à NF continua no procedimento do financeiro.

### Operações do estoque

Em **Coletor → Estoque**, operadores e administradores selecionam o produto e as posições planejadas. A seleção prepara o roteiro. O coletor exige o código correspondente em cada etapa antes de liberar a quantidade.

| Operação | Leituras em ordem | Resultado no WMS |
| --- | --- | --- |
| Recebimento | Localização de entrada e produto | Soma a quantidade recebida à posição de entrada. |
| Armazenagem | Origem, produto e destino | Transfere o produto da posição de entrada para o armazenamento. |
| Movimentação | Origem, produto e destino | Transfere o saldo livre entre posições. |
| Inventário | Localização e produto | Registra o total contado naquela posição, inclusive zero, respeitando reservas. |

O histórico registra o operador, as leituras, a quantidade e a referência do documento quando informada. Leituras aceitas permanecem disponíveis ao reabrir a operação. Se o saldo de uma posição for alterado durante o inventário, reabra a contagem em uma nova operação. O WMS atualiza somente o estoque físico por posição. Os saldos importados do Bling continuam como referência externa.

## Empresas

O seletor no cabeçalho mostra apenas empresas ativas vinculadas ao usuário. Administradores gerenciam empresas, usuários e papéis em **Configurações → Empresas**. A migração mantém o tenant original da Nadel CNC e cadastra ND Pneumática e Nadel Ferramentas para configuração independente. Cada empresa tem seu catálogo, seus endereços, suas credenciais e suas impressoras.

## Catálogo e estoque físico

- Em **Localizações → Locais de estoque**, cadastre galpões, áreas ou corredores com os tipos e a profundidade usados pela Nadel.
- Em **Localizações**, consulte os endereços importados, abra os produtos vinculados e encontre os produtos ativos sem localização. Para cadastrar um endereço adicional, informe o identificador da etiqueta existente, o local, a ordem de coleta e a capacidade.
- O grupo **Importadas do Bling** reúne endereços novos da sincronização. A mesma referência usa uma única localização dentro da empresa. Endereços existentes são reaproveitados e a importação preserva os saldos físicos, reservas e vínculos manuais.
- Em **Produtos → Estoque e localização**, adicione localizações complementares e consulte a última contagem física de cada posição. Para contar, use **Contar no coletor**. O Bling pode sugerir a primeira posição de um produto que nunca teve endereço operacional. Depois do primeiro vínculo, o WMS é a fonte dos endereços físicos. Mudanças no Bling atualizam apenas a referência externa, inclusive após a remoção manual de todas as posições.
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
