# Impressão de etiquetas Mercado Livre Full

## Configuração no WMS

1. Selecione a empresa e abra **Configurações → Impressoras** como administrador.
2. Cadastre a Zebra. Para **Rede TCP**, informe o IPv4 privado da impressora. O agente usa RAW na porta 9100. Para **Fila do Windows**, informe o nome exato da fila local de uma impressora configurada para ZPL, inclusive USB.
3. Copie a chave fornecida pelo WMS e baixe o agente na mesma tela. Instale-o no computador que alcança a impressora. Ao cadastrar outra empresa ou outra impressora, use outra configuração e a chave dessa impressora.
4. Use **Imprimir teste** e confira a saída no equipamento. Selecione a impressora padrão da empresa, se houver mais de uma.

## Instalação do agente

No **Windows PowerShell 5.1**, abra a pasta do arquivo baixado. Execute o comando correspondente, alterando o IP ou nome da fila. Digite a chave no campo protegido quando solicitado.

Rede:

    .\agente-impressao.ps1 -Acao Configurar -Nome Zebra -Servidor 'https://apwms.aptechinfo.app.br' -Modo rede -Destino '192.168.1.50' -AoEntrar

USB:

    .\agente-impressao.ps1 -Acao Configurar -Nome Zebra -Servidor 'https://apwms.aptechinfo.app.br' -Modo windows -Destino 'ZDesigner ZD421' -AoEntrar

O argumento **-AoEntrar** registra uma tarefa agendada que inicia com esse usuário do Windows. Sem esse argumento, execute manualmente o comando abaixo e deixe a janela aberta durante a operação.

    .\agente-impressao.ps1 -Acao Executar -Nome Zebra

Use um nome de configuração distinto para cada impressora. A chave local é protegida pelo Windows e só pode ser aberta pelo usuário que configurou o agente. Caso a política da estação bloqueie o script baixado, a TI deve liberar o arquivo aprovado conforme a política da empresa.

O agente precisa acessar o WMS por HTTPS. A impressora de rede só precisa aceitar conexões do computador com o agente. O WMS não precisa de portas de entrada no computador, e a porta RAW da impressora não precisa ser publicada na internet.

## Operação

Na remessa importada, confira SKU, código da etiqueta e quantidade na prévia. Selecione a impressora e use **Imprimir todas** ou ajuste as quantidades dos blocos selecionados antes de imprimir. Use o histórico para acompanhar a fila ou solicitar uma reimpressão. O ZPL oficial original pode ser baixado no mesmo painel.

**Enviado à impressora** significa que o agente escreveu para a porta RAW ou que a fila do Windows aceitou o trabalho. Confira a saída física antes de colar a etiqueta. **Envio sem confirmação** pode significar que a impressão ocorreu sem retorno ao WMS. Confira a saída antes de solicitar outra cópia.

O agente repete o envio do resultado ao WMS se houver falha de comunicação. Cada trabalho é entregue uma vez para despacho e nunca retorna automaticamente à fila quando o resultado da impressão fica indeterminado. As reimpressões constam do histórico com referência ao trabalho anterior. Nenhuma impressão altera os saldos ou as quantidades da remessa.
