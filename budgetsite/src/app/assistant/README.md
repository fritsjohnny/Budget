# Budget AI

O painel flutuante está disponível nas telas autenticadas. A inferência ocorre
no Android por LiteRT-LM. O aplicativo valida as ações e controla as confirmações.
A revisão manual de compras continua disponível sem modelo.

## Ativação local

Em Android, toque em Ativar Budget AI e aceite a licença e o download.
O app baixa automaticamente o Gemma 4 E2B multimodal de uma revisão fixa,
em Wi-Fi, para armazenamento privado sem backup. São 2.583.085.056 bytes.
O download pode ser cancelado e retomado. O arquivo só é ativado após
verificação SHA-256. A importação manual fica nas configurações avançadas.

Origem: https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm
Revisão: 7fa1d78473894f7e736a21d920c3aa80f950c0db
Licença do arquivo: Apache-2.0
SHA-256: ab7838cdfc8f77e54d8ca45eadceb20452d9f01e4bfade03e5dce27911b27e42

A execução, memória, tempo de resposta e visão precisam de validação física
no S24 Ultra. No navegador, a inferência e a voz nativas não estão disponíveis.
O OCR Latin do ML Kit está incluído no APK. A imagem fica temporariamente no
cache privado e é removida após análise ou descarte. A visão é uma opção
explícita. O reconhecimento de voz exige suporte on-device do Android 12 e
permissão de microfone ao tocar. A síntese usa uma voz local instalada.

## Ferramentas e privacidade

As consultas à API exigem consentimento no painel. Imagens e OCR permanecem
locais. O catálogo é consultado pelos endpoints existentes. A checagem de
duplicatas de propostas de cartão é indicativa e abrange referências adjacentes.
As propostas de imagem são editáveis e ainda exigem entrada pelo formulário
normal do Budget.

O contexto contém rota conhecida, componente e seleção disponibilizada pelo
adaptador. O histórico mantém até oito eventos sem valores financeiros.
Contexto e aprendizado podem ser pausados. A memória opt-in usa armazenamento
seguro por usuário e permite edição e remoção. Categorias escolhidas manualmente
são memorizadas após salvar a compra com sucesso. Isso não retreina o modelo.
O painel permite revisar e compartilhar um relatório técnico local sem valores
ou parâmetros por padrão.

O fluxo de ferramentas aceita no máximo quatro rodadas por pedido. A API
disponibiliza ferramentas somente quando habilitada para o proprietário
configurado. Escritas por assistente ficam desabilitadas por padrão. A prévia
de categoria e de ajuste de valor exige token protegido, expiração e confirmação
separada na UI. Ajustes usam os serviços existentes de despesas e receitas,
com escopo limitado a registros simples e revalidação transacional.
Propostas simples de despesas e receitas também podem ser revisadas e confirmadas
a partir de texto ou imagem. Cartões e parcelas continuam no fluxo manual.
Consulte o guia do backend antes de habilitar qualquer recurso.

## Fonte e build

Execute `node scripts/assistant-source.js` em budgetsite para atualizar o índice
curado de fontes do front antes do build. O índice inclui somente os arquivos
explicitamente permitidos pelo script. A revisão indica o HEAD usado na geração.
O backend incorpora modelos, controladores e serviços selecionados no csproj.
As fontes são consultadas em trechos com hash e versão. Revise a lista antes
de incluir novos arquivos. Configurações e credenciais ficam fora do índice.

Os alertas de vencimento e margem são locais e opt-in. As consultas exigem
consentimento na sessão. A atualização ocorre ao abrir o painel, com intervalo
mínimo de 15 minutos. Não há serviço em segundo plano ou microfone contínuo.

O ícone usa o mesmo SVG no botão e no painel. As fatias e estrelas animam
independentemente. A animação pausa em segundo plano e respeita movimento reduzido.

## Entregas e critérios

- Base implementada. Modelo local, revisão de compras e ações tipadas. Validar
  inferência real, idioma, memória e voz no S24 Ultra.
- Ferramentas em desenvolvimento. SELECT com tabelas lógicas por proprietário,
  parâmetros, limite de linhas e tempo. Validar contra SQL Server em ambiente
  isolado. Inclui contas, cartões, lançamentos, aplicações, rendimentos e vínculos.
  Escrita limitada a categorias e ajustes simples via domínio, prévia e confirmação.
  Diagnósticos de requisição registram somente controlador, status e faixa de tempo.
- Imagens em desenvolvimento. OCR, câmera, galeria, compartilhamento e visão
  opcional. Validar fotografias, recibos e faturas reais com consentimento.
  Integrar propostas aos diálogos de domínio e ampliar checagem de duplicidade.
- Projeções em desenvolvimento. Totais mensais do Budget, simulação em centavos
  e comparação à vista/parcelado com rendimentos separados. Validar previsões,
  parcelas futuras e tratamento de terceiros com casos reais autorizados.
- Contexto em desenvolvimento. Adaptadores de cartões, contas e orçamento.
  Acrescentar seleção de registros, resultados de ações e navegação validada.
- Próxima fase. Baixar despesas e receber receitas no domínio, transferências
  internas e conciliação. Exigir prévia, confirmação, idempotência e desfazer
  apenas operações reversíveis. Nenhum pagamento bancário real.
- Próxima fase. PDF, boletos, QR e extratos com extração local, validação de
  campos e confirmação. Detectar duplicatas e inconsistências de parcelas.
- Próxima fase. Resumos e alertas locais opt-in com agendamento econômico,
  explicação das evidências e filtros de terceiros. Validar alertas sem microfone
  ou captura contínua.
- Próxima fase. Ampliar diagnóstico para logs sanitizados de app/API e
  snapshots revisados de fonte. Validar mascaramento antes de exportar.

## Incremento local em validação

- O registro dos plugins locais ocorre antes de `super.onCreate`, conforme
  o ciclo do Capacitor 7. A ordem tem teste estático e há um teste Android
  instrumentado do bridge. Execute este último em aparelho autorizado.
- O download apresenta códigos de falha sanitizados. A validação de hash e
  a exigência de Wi-Fi permanecem ativas.
- Baixas, recebimentos e transferências internas têm propostas tipadas e
  confirmação via API. Exigem validação em SQL Server isolado antes de habilitar
  escrita. A transferência não movimenta dinheiro em bancos.
- PDF e códigos são lidos localmente. O PDF considera até cinco páginas e a
  análise textual usa até 5.000 caracteres. Leituras parciais são indicadas.
- Conciliação de cartão, CRUD completo, desfazer, proatividade agendada e
  validação multimodal no S24 continuam pendentes. Alertas existentes são
  consultados ao abrir o painel.
- Não publique nem instale este incremento sem coordenação. A versão permanece
  1.0.6 até a próxima publicação autorizada.

## Referências

https://github.com/google-ai-edge/LiteRT-LM/blob/main/docs/api/kotlin/getting_started.md
https://developers.google.com/ml-kit/vision/text-recognition/v2/android
