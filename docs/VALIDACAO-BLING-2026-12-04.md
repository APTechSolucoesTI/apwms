# Validação do Bling na Nadel CNC

A auditoria consultou PostgreSQL, BullMQ/Redis e os logs retidos do worker em produção por meio do Dokploy, em modo somente leitura. A janela inicial foi de 3 de dezembro de 2026 às 09h01 a 4 de dezembro de 2026 às 09h01, no horário de São Paulo. Nenhuma chamada ao Bling ou alteração de dados operacionais foi necessária.

## Entrega e reflexo no catálogo

| Evento | Recebidos | Processados | Pendentes | Falhas |
|---|---:|---:|---:|---:|
| Criação de produto | 1 | 1 | 0 | 0 |
| Alteração de produto | 4 | 4 | 0 | 0 |
| Exclusão de produto | 1 | 1 | 0 | 0 |

Os seis eventos foram identificados na conexão Nadel CNC. Cada evento foi aplicado uma vez e possui um log da sincronização associado ao recebimento. Os cinco eventos de criação e alteração gravaram um produto. A exclusão concluiu a rotina sem importar itens. A auditoria de 3 de dezembro às 13h13 indica que era um teste assinado com um produto de QA, posteriormente removido. O produto não está no catálogo atual.

O histórico tinha 351 recebimentos de webhook processados. A auditoria não encontrou pendências, falhas persistentes ou eventos vinculados à empresa errada. Os seis eventos da janela não incluíam estoque, fornecedor ou entrega duplicada. Os payloads de produto continham apenas o identificador. Assim, os logs confirmam a gravação pelo worker, mas não registram os valores anteriores e posteriores de descrição, SKU, situação, localização ou foto para provar cada alteração em produção.

O catálogo vinculado à integração tinha 6.231 produtos, dos quais 1.718 registravam a referência de localização do Bling e 3.224 tinham imagem. O endereço físico do WMS continua sendo responsabilidade da operação no WMS.

## Cota e filas

- O Bling publica limites de três requisições por segundo e 120 mil por dia por conta. O WMS usa Redis para compartilhar a cadência de 600 ms entre chamadas de API e worker, com intervalo de quatro segundos para OAuth. O cliente respeita `Retry-After` em resposta a `429`. [Limites oficiais do Bling](https://developer.bling.com.br/limites)
- Vinte reconciliações incrementais e 53 sincronizações pontuais concluíram no recorte. Uma carga integral concluída iniciou às 11h20 de 3 de dezembro. Quatro cargas integrais anteriores falharam. Duas registraram a mensagem legada de limite temporário e duas receberam HTTP 400. A última mensagem de limite foi às 09h19 daquele dia. Os registros antigos não informam o período do limite. O worker não repetiu cargas integrais nas reconciliações incrementais observadas.
- Nenhum dos 709 registros do Bling recuperados dos logs retidos do worker indicou novo limite, falha de sincronização ou erro de OAuth. No Redis, havia 16 reservas no contador do dia UTC e nenhuma pausa ativa na amostragem. Esse número mede reservas do WMS. A cota total da conta inclui outros aplicativos. O campo `requisicoes_bling` salvo nos logs é cumulativo e não deve ser somado entre execuções.
- As filas de recebimento do webhook e armazenamento de fotos não tinham jobs em espera, ativos, atrasados ou com falha. A fila de sincronização tinha um job atrasado pertencente à agenda horária, nenhum em espera ou ativo e 15 falhas históricas retidas. Nenhuma dessas falhas tinha timestamp dentro das últimas 24 horas na leitura do Redis.
- A conexão possui credenciais armazenadas e realizou consultas com sucesso nas sincronizações observadas. A auditoria não forçou renovação de OAuth nem iniciou uma carga no Bling.

## Testes controlados

Os 46 testes selecionados passaram em nove arquivos, com PostgreSQL e Redis locais descartáveis. O conjunto cobre recebimento com assinatura, repetição da entrega, aplicação no cadastro, recuperação de encaminhamento, limite de tentativas, resposta `429`, pausa global, sincronização de produtos e tratamento de fotos e localizações.
