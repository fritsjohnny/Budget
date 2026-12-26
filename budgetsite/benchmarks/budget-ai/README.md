# Benchmark local da Budget AI

Executa apenas casos sintéticos contra `127.0.0.1`. Nenhum modelo é
baixado ou instalado. O servidor deve estar iniciado separadamente com arquivos
locais e suporte a ferramentas. A API do benchmark não executa SQL nem grava
dados. Nenhum arquivo de imagem do usuário é lido.

## Execução

Com uma versão compatível do llama.cpp já disponível e arquivos locais:

    llama-server -m modelo.gguf --mmproj projetor.gguf --host 127.0.0.1 --port 8080 -c 2048 --jinja
    python benchmark.py --port 8080 --pid 1234 --label qwen-4b --runtime-version COMMIT --context 2048
    python benchmark.py --port 8080 --vision --repeats 3 --model-file modelo.gguf
    python -m unittest -v test_benchmark.py

Omita `--mmproj` em testes somente de texto. Use `--vision` apenas quando o
projetor compatível estiver carregado. O teste envia um PNG vermelho gerado
em memória como data URI ao servidor local. O caso de visão é marcado como
ignorado quando a opção não está ativa. O teste automatizado usa um servidor
HTTP simulado, sem modelo.

O relatório inclui exatidão dos argumentos e ferramentas esperados, validade
do JSON e dos tipos, latência total por requisição e pico amostrado de memória
residente quando `--pid` está disponível. No Windows a medida usa o working
set do processo. No Linux usa VmRSS. GPU, outros processos e memória total do
aparelho ficam fora da medida. A amostragem pode perder picos curtos. A versão
e o contexto são informados pelo operador. O hash opcional identifica o arquivo
de pesos, sem identificar o projetor. Registre também o hash do projetor e as
opções do servidor ao comparar resultados.

Os casos de cálculo e SQL verificam a chamada estruturada. Não executam a
consulta nem certificam equivalência semântica entre consultas. A comparação
SQL é literal. Respostas sem ferramenta são avaliadas pela presença de texto
para casos ambíguos. Uma resposta textual incorreta pode passar esse critério.
Nos casos de soma e resumo mensal, uma segunda rodada recebe o resultado
sintético da ferramenta e mede a resposta numérica exata.
Amplie os casos antes de usar os resultados para selecionar um modelo.
Não há medida térmica ou teste em aparelho neste benchmark.

## Avaliação de modelos

Fontes consultadas em dezembro de 2026.

- [Qwen3.5-9B](https://huggingface.co/Qwen/Qwen3.5-9B) e
  [Qwen3.5-4B](https://huggingface.co/Qwen/Qwen3.5-4B) são multimodais
  sob Apache 2.0. A conversão GGUF deve ser verificada pela origem, revisão e
  hash. O [GGUF 4B Q4_K_M](https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF/blob/main/Qwen3.5-4B-Q4_K_M.gguf)
  listado pelo projeto tem 3,03 GB de pesos, além do
  [projetor](https://huggingface.co/ggml-org/Qwen3.5-4B-GGUF/tree/main).
  Uma [conversão comunitária 9B](https://huggingface.co/axteam/Qwen3.5-9B-GGUF)
  informa cerca de 5,8 GB para Q4_K_M. Esse tamanho depende da conversão.
- [llama.cpp](https://github.com/ggml-org/llama.cpp) documenta
  [Android](https://github.com/ggml-org/llama.cpp/blob/master/docs/android.md)
  e [visão com mmproj](https://github.com/ggml-org/llama.cpp/blob/master/docs/multimodal.md).
  Compatibilidade depende da versão, do backend e do projetor. Os
  [recursos do servidor](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
  incluem chamadas de ferramentas com `--jinja`. Um
  [relato de falha Vulkan](https://github.com/ggml-org/llama.cpp/issues/26921)
  mostra a necessidade de validar a visão no hardware alvo.
- [Gemma 4 E4B LiteRT-LM](https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm)
  declara Apache 2.0, acesso público e arquivo de 3,66 GB. A ficha publica
  resultados de S26 Ultra. Esses números não medem o S24 Ultra.
  [Gemma 4 12B LiteRT-LM](https://huggingface.co/litert-community/gemma-4-12B-it-litert-lm/blob/main/gemma-4-12B-it.litertlm)
  lista arquivo de 6,88 GB e Apache 2.0. A
  [documentação Google](https://developers.google.com/edge/litert-lm/models/gemma-4)
  indica E2B e E4B para LiteRT-LM móvel, com modelos maiores em evolução.
  A existência do arquivo 12B não comprova execução no S24.
- A [Samsung informa 12 GB de RAM no S24 Ultra](https://www.samsung.com/us/support/answer/ANS10000756/).
  RAM disponível é menor e depende do Android e dos outros aplicativos.
  Como hipótese, pesos quantizados, projetor, cache de contexto, buffers e
  runtime podem pressionar a memória. O 9B e o 12B têm maior risco de
  encerramento por falta de memória. Priorize a comparação de qualidade do 9B
  e do 12B, mantendo 4B e E4B como alternativas. Latência, consumo e qualidade
  no S24 exigem medição.

O adaptador implementado usa o protocolo HTTP local do llama.cpp. Resultados
de desktop não comprovam desempenho no Android. O teste Android abaixo usa
prompts JSON próprios e não é diretamente comparável às chamadas nativas
do servidor. Uniformize os prompts e critérios antes de comparar pontuações.

## Medição Android opcional

O app mantém um adaptador nativo `LocalAiRuntime` e um teste instrumentado
`LocalAiBenchmarkTest` para o modelo LiteRT-LM já instalado. O teste usa apenas
prompts sintéticos e não consulta a API ou o banco. O modo de imagem cria um
PNG sintético temporário. A saída em `BudgetAiBenchmark` contém métricas
agregadas, latência a frio, PSS amostrado e estado térmico do Android.
PSS do processo não inclui toda a memória de GPU. Os testes de instrumentação
podem interromper o app, portanto só execute após coordenação com o proprietário
do aparelho. Por padrão o teste é ignorado sem `budgetAiBenchmark=true`.
O teste foi preparado para o modelo LiteRT instalado. O adaptador Android
llama.cpp ainda requer integração JNI e validação antes de uma comparação
equivalente no S24. Não houve medição física nesta etapa.
