# Benchmark harmonizado PT-BR

Os casos em `harmonized-cases.json` são sintéticos e iguais para os dois
protocolos. O protocolo `tools` usa chamadas de função OpenAI-compatible.
O protocolo `json` solicita o objeto de chamada no conteúdo da resposta.
O primeiro turno exige nome e argumentos exatos ou esclarecimento explícito.
O segundo turno fornece o resultado de uma chamada válida e exige JSON exato.
Números JSON equivalentes são aceitos, booleanos não são números. Campos extras,
chaves duplicadas e números não finitos são rejeitados.

## Executar

Na pasta `budgetsite/benchmarks/budget-ai`, com Python 3.11 ou superior

    python -m unittest -v test_harmonized.py test_benchmark.py
    python harmonized.py run-local --protocol tools --port 8080 --vision
    python harmonized.py run-local --protocol json --port 8080 --vision

O servidor deve estar previamente iniciado em loopback. O cliente bloqueia
redirecionamentos e desativa proxies. Omita `--vision` para pular os dois
casos de imagem. O relatório informa os casos pulados. Ausência de resposta
em caso não pulado conta como falha. A latência inclui a requisição completa.
Registre modelo, hash dos pesos/projetor, runtime, hardware e parâmetros junto
ao resultado. A temperatura e a semente são solicitadas, mas o runtime pode
ignorá-las.

## Outros runtimes

Exporte as mesmas entradas para um adaptador nativo. Cada linha contém `id` e
`request`. O adaptador deve consumir as mensagens, parâmetros e imagens
data URI e produzir um JSONL com `id` e `response`. `response` tem o formato
de mensagem, com `content` ou `tool_calls` conforme o protocolo.

    python harmonized.py export --protocol json > requests.jsonl
    python harmonized.py score --protocol json --responses responses.jsonl
    python harmonized.py export --protocol json --phase followup --responses responses.jsonl > followup.jsonl
    python harmonized.py score --protocol json --phase followup --responses answers.jsonl

O export de segundo turno só inclui chamadas corretas. O score considera
respostas ausentes como falhas. Compare sempre a mesma seleção de casos e
registre os casos de visão não executados. O formato permite um adaptador
Android, mas este diretório não instala nem executa modelos no aparelho.

## Dados e segurança

As consultas são executadas em SQLite `:memory:` com tabelas sintéticas.
Após a criação dos dados, `query_only` e um authorizer permitem apenas
SELECT sobre as tabelas permitidas e funções limitadas. Há limite de
instruções, tamanho de consulta, parâmetros e linhas retornadas. A pontuação
de SQL compara o texto exato solicitado, mesmo se outra consulta tiver o
mesmo resultado. SQLite não reproduz o dialeto ou as permissões do SQL Server.
Nenhuma conexão ao BudgetAPI ou ao banco real é aberta.

As imagens são PNGs de recibos fictícios gerados localmente, inclusive um
caso ambíguo. Não são fotos reais. O teste mede extração estruturada e não
substitui avaliação de OCR, fotos ruins, memória, temperatura ou privacidade
no S24. A suíte cobre poucos exemplos e não certifica segurança para escrita.
