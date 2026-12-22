# Historico de versoes do InfoBoard

## 1.3.3 - 22/12/2026

- Corrige a classificação quando o PBX está livre e o monitor NPX confirma ligação ativa. Exibe o ramal e os dados da chamada NPX, incluindo ligações internas ou ocupação sem número confirmado.
- Centraliza as setas de direção das ligações externas e colore as pílulas de entrada em verde e de saída em azul.
- Em espaço reduzido, aplica rolagem contínua da direita para a esquerda ao conteúdo completo das pílulas de ligação e pausa. O cronômetro continua sendo atualizado durante o movimento. Respeita a preferência de movimento reduzido.

## 1.3.2 - 01/12/2026

- Diferencia os estados livre, em ligação e em pausa nos cartões PBX com tons mais definidos de verde, vermelho e azul.
- Exibe cliente, mensagem, horário e setor nos Pendentes do PrixChat também no F11. Os detalhes dos pendentes e dos analistas oferecem link direto para a conversa quando o identificador está disponível.
- Oculta Pausar e Eventos no rodapé do F11 e usa as cores de conexão nos indicadores NPX, PRIX e PBX.
- Mantém a lista do Monitor TEF parada por 12 segundos entre os movimentos da rolagem automática.
- Padroniza cores, etapas numeradas e diagnósticos no instalador e no atualizador para Windows.
- Antes de parar o painel, o atualizador confere o serviço e a porta. Em caso de divergência com o `.env`, orienta a correção manual. A restauração do backup exige confirmação.

## 1.3.1 - 30/11/2026

- Redistribui os cartões automáticos no modo Livre do PrixChat quando o último pendente é puxado. Os cartões fixados mantêm a posição.
- Mostra a direção e o ramal em ligações NPX com apenas uma ponta identificada. Exibe o nome do outro analista quando o monitor confirma os dois lados.

## 1.3.0 - 29/11/2026

- Atualiza o painel de atendimento com os modos Analista e TV. O F11 mantém os cabeçalhos das três áreas, os indicadores e o relógio.
- Adiciona foco nas filas de Voz, identificação de ramais NPX e PBX e indicadores direcionais de chamadas internas quando confirmadas.
- Reorganiza o PrixChat com contagem por analista, ordenação, arraste, tela de detalhes e espaço ajustável.
- Adiciona o Monitor TEF com fila de instalações TEF e SmartPOS, destaque por urgência e detalhes da solicitação.
- Atualiza a consulta SEFAZ e melhora a indicação de falhas de coleta.
- Sinaliza dados de Voz desatualizados, preserva o foco no PrixChat, oculta nomes e mensagens pendentes no F11 e mostra o nível de urgência do Monitor TEF por escrito.
- Atualiza a dependência transitiva `follow-redirects` para corrigir um alerta de segurança.

## 1.2.7 - 29/10/2026

- Exibe na fila somente analistas presentes na Beatriz; o PBX complementa o estado de um cartão existente, sem criar presença nem contagem online por conta própria.

## 1.2.6 - 28/10/2026

- Preserva as quebras de linha Windows nos BATs baixados do GitHub, mantendo o atualizador publicado identico ao arquivo validado localmente.

## 1.2.5 - 28/10/2026

- Instalador e atualizador corrigem a URL legada do PBX para `https://sip33.tsinfo.net.br`, com backup privado e preservacao de credenciais e URLs personalizadas. O rollback do atualizador restaura o `.env` anterior.
- Estado de ramal nao confirmado aparece em cinza com explicacao ao passar o mouse; amarelo fica reservado a chamada tocando.
- Corrige a substituicao do registro de versao existente no Windows PowerShell 5.1.

## 1.2.4 - 28/10/2026

- Exibe a versao instalada com tamanho legivel abaixo da marca, sem deslocar o titulo do painel; a data e hora da aplicacao aparecem ao passar o mouse ou focar o indicador.
- Registra a data e hora reais apos cada instalacao ou reinstalacao, mesmo na mesma versao, e apos cada atualizacao validada pelo servico.
- Revisa a integracao NPX, incluindo tratamento de indisponibilidade e consistencia dos dados apresentados aos analistas.

## 1.2.3 - 26/10/2026

- Impede sobreposicao das coletas NPX e consulta as cinco filas em etapas sincronizadas, reduzindo rajadas sem defasar os setores.
- Recupera falhas transitorias sem descartar uma sessao NPX valida e identifica dados de analistas nao confirmados durante indisponibilidade.
- Amplia a validacao HTTP do atualizador e registra a ultima causa observada para tornar a inicializacao e o rollback mais confiaveis.

## 1.2.2 - 25/10/2026

- Consolida a validacao do atualizador em Windows e a distribuicao com a verificacao remota aprovada.

## 1.2.1 - 25/10/2026

- Corrige a verificacao do diretorio temporario nos testes do atualizador para ambientes Windows do GitHub Actions, mantendo o comportamento do instalador e do atualizador.

## 1.2.0 — 25/10/2026

- Atualizador do Windows em arquivo BAT unico: confere a revisao publicada no GitHub, prepara Node/dependencias, compara a versao instalada e valida o servico/HTTP apos aplicar.
- Backup privado e tentativa de rollback em caso de falha da atualizacao, preservando `.env` e mapa de analistas.
- Instalacao e desinstalacao revisadas, com validacao de runtime, identificacao de servico e protecoes para configuracoes locais.
- Aperfeicoamentos de seguranca, acesso ao painel, estados NPX/PBX, interface e testes automatizados.
- Publicacao restrita aos arquivos necessarios ao InfoBoard, com verificacao de fontes, versao e dados privados antes da entrega.

## 1.1.1 — versao anterior

- Identificacao de ramal corrigida no mapa de analistas e ajustes de interface e do atualizador.

O numero oficial da versao fica em `package.json` e `package-lock.json`. Cada versao publicada recebe uma tag Git `vX.Y.Z` apontando para o commit correspondente. O atualizador busca a revisao mais recente de `master` e mostra a versao instalada e a versao do pacote antes de aplicar. A tag e o changelog permitem identificar e recuperar entregas anteriores.
