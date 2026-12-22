# mercos-sdk

SDK TypeScript **não oficial** para a [API de integração do Mercos](https://docs.mercos.com).
Usa o `fetch` nativo, sem dependências de runtime. Trata o 429 e a paginação, os dois pontos que a
[homologação do Mercos](https://docs.mercos.com/reference/homologação) cobra antes de liberar a
produção.

[English version](./README.en.md)

> Este projeto não tem vínculo com a Mercos. Os tipos saem da documentação pública e podem
> divergir do comportamento real da API.

## Instalação

```sh
npm install mercos-sdk
```

Requer Node 22 ou mais recente. Também roda em Deno, Bun e Cloudflare Workers, porque depende
apenas de `fetch`, `URLSearchParams` e `AbortSignal`.

## Uso

```ts
import { collect, createMercos, MercosError, StatusPedido } from "mercos-sdk";

const mercos = createMercos({
  applicationToken: process.env.MERCOS_APPLICATION_TOKEN!,
  companyToken: process.env.MERCOS_COMPANY_TOKEN!,
  environment: "sandbox", // ou "production", depois da homologação
});

await mercos.tokenStatus();

// A paginação acontece dentro do iterador.
for await (const cliente of mercos.clientes.list({ changedAfter: "2024-01-01 00:00:00" })) {
  console.log(cliente.id, cliente.razao_social);
}

const orcamentos = await collect(mercos.pedidos.list({ filters: { status: StatusPedido.Orcamento } }));

// O ID vem do header MeusPedidosID.
try {
  const { id, numero, itens } = await mercos.pedidos.create({
    cliente_id: 7172892,
    data_emissao: "2024-10-31",
    condicao_pagamento: "30 dias",
    itens: [{ produto_id: 19176097, quantidade: 20, preco_tabela: 48.6 }],
  });
} catch (error) {
  if (error instanceof MercosError && error.kind === "validation") {
    for (const { campo, mensagem } of error.fieldErrors) console.error(campo, mensagem);
  }
}
```

## Só no servidor

A API do Mercos recusa o preflight de CORS, então não funciona a partir do navegador. Além
disso, os dois tokens dão acesso total à conta e não podem chegar ao cliente. O SDK se recusa
a iniciar quando detecta um navegador. Chame-o do seu backend e exponha ao navegador apenas as
rotas de que a sua aplicação precisa.

## Comportamento

### Throttling

O limite de requisições do Mercos é global, vale para todas as rotas. Por isso cada cliente
criado com `createMercos` envia uma requisição por vez, mesmo que você dispare várias em
paralelo. Ao receber um 429, o SDK espera o `tempo_ate_permitir_novamente` informado mais meio
segundo e reenvia. A fila fica parada durante a espera. O 429 também traz
`limite_de_requisicoes`; no sandbox, em 2026-12-21, era 1, com espera de 5 segundos.

Dois limites devolvem o controle para você, com um `MercosError` de `kind` igual a
`"rate_limit"` e o campo `retryAfterSeconds`:

| Opção            | Padrão | Significado                                             |
| ---------------- | ------ | ------------------------------------------------------- |
| `maxRetries`     | 5      | Repetições da mesma requisição depois de um 429.        |
| `maxWaitSeconds` | 60     | Espera máxima aceita para um único 429, em segundos.    |

Use um cliente por par de tokens no processo. Dois clientes não dividem a fila.

A opção `minIntervalMs` define o menor tempo entre o início de duas requisições. O padrão é 0. Em
2026-09-20, a conta sandbox aceitava uma requisição a cada 5,5 segundos, mais ou menos. Seis
leituras seguidas levaram cinco respostas 429 sem intervalo, e nenhuma com 5500 ms ou mais. A
rodada espaçada também foi mais rápida, 28 segundos contra 33, e fez metade das requisições. O
limite de uma conta de produção pode ser outro, então meça com o `onAttempt` antes de escolher
um valor.

### Observar as requisições

A opção `onAttempt` é chamada depois de cada tentativa HTTP, repetições incluídas. Serve para o
registro de requisições que a homologação do Mercos pede, ou para métricas.

```ts
const mercos = createMercos({
  applicationToken,
  companyToken,
  minIntervalMs: 6000,
  onAttempt({ method, route, status, attempt, durationMs, retryInSeconds }) {
    console.log(method, route, status, `tentativa ${attempt}`, `${durationMs} ms`, retryInSeconds ?? "");
  },
});
```

O evento tem `method`, `path` como foi enviado, `route` com cada trecho numérico como `{id}`,
`attempt` a partir de 1, `status`, `durationMs` e `retryInSeconds` quando outra tentativa vem
depois. Num 429, `requestLimit` traz o `limite_de_requisicoes`. O `status` é `undefined` numa
falha de rede ou num timeout, e `error` diz qual dos dois foi. O evento não tem corpo, query nem
header, então registrá-lo não vaza token nem dado de cliente. Um erro lançado pela função é
ignorado.

### Timeout e falhas passageiras

Cada tentativa tem um tempo limite, de 30 segundos por padrão. Sem isso, uma requisição que nunca
responde seguraria a fila, e com ela todas as chamadas seguintes. Passado o limite, a chamada falha
com um `MercosError` de `kind` igual a `"timeout"`. Ajuste `timeoutMs` no `createMercos` ou numa
chamada só: `mercos.pedidos.get(55, { timeoutMs: 5000 })`. Zero desliga o limite.

Uma leitura (`GET`) que falha na rede, estoura o tempo ou recebe 502, 503 ou 504 é reenviada até
duas vezes, depois de 1 e de 2 segundos. Uma escrita nunca é reenviada: a primeira tentativa pode
ter criado o pedido mesmo sem a resposta ter chegado. `maxRetries: 0` também desliga essas
repetições.

### Paginação

As listagens do Mercos são incrementais. O cursor é `alterado_apos`, e o header
`MEUSPEDIDOS_LIMITOU_REGISTROS` com valor 1 avisa que há mais páginas. O iterador do SDK:

- usa como próximo cursor a penúltima `ultima_alteracao` distinta da página, devolvida como o
  servidor escreveu. Esse campo tem resolução de um segundo, e o corte da página pode cair no
  meio de um segundo. Com o recuo, o último segundo é relido inteiro, seja o `alterado_apos` do
  servidor estrito ou inclusivo;
- descarta os registros que voltam repetidos por causa desse recuo;
- lança um erro de `kind` igual a `"pagination"` se o servidor prometer mais páginas e a
  página inteira tiver a mesma `ultima_alteracao`, porque aí não há para onde recuar. Em
  pedidos, um `registros_por_pagina` maior costuma resolver.

Para sincronizar de forma incremental, guarde a maior `ultima_alteracao` que você recebeu e
passe-a em `changedAfter` na próxima execução.

Sem `changedAfter`, a lista traz tudo, inclusive os registros excluídos, que vêm com
`excluido: true`. Confira esse campo. O SDK pede desde `2000-01-01 00:00:01`, um segundo depois da
data que o Mercos mostra para a primeira carga. Com a data exata, `2000-01-01 00:00:00`, algumas rotas
escondem os excluídos: em 2026-12-21, `/v1/funil`, `/v1/nota_fiscal` e `/v2/nota_fiscal` escondiam, e
produtos, clientes e categorias não. Em produtos e clientes, `filters: { excluido: false }` deixa os
excluídos de fora, e `true` traz só eles.

`listPages` faz o mesmo percurso de `list` e entrega um array por requisição, já sem os
repetidos. Serve para salvar o progresso a cada página.

### Erros

Todo erro lançado pelo SDK é um `MercosError`. O campo `kind` diz o que aconteceu:

| `kind`                | Quando                                                        |
| --------------------- | ------------------------------------------------------------- |
| `auth`                | 401 ou 403: tokens ausentes, inválidos ou sem permissão.      |
| `validation`          | 400, 412 ou 422. Veja `fieldErrors`.                          |
| `not_found`           | 404.                                                          |
| `rate_limit`          | 429 além dos limites configurados.                            |
| `server`              | 5xx.                                                          |
| `network`             | O `fetch` falhou. A causa original fica em `cause`.           |
| `timeout`             | Sem resposta dentro de `timeoutMs`.                           |
| `unexpected_response` | Resposta fora do contrato, como um 201 sem `MeusPedidosID`.   |
| `pagination`          | O cursor não avançou.                                         |
| `config`              | Uso inválido do SDK, recusado antes de qualquer requisição.   |
| `http`                | Outro status de erro, como 405.                               |

A API devolve `erros` em quatro formatos diferentes conforme a rota. O SDK normaliza todos
para `fieldErrors: { campo?: string; mensagem: string }[]`.

Os tokens nunca aparecem em mensagens de erro. Se a API ecoar um token no corpo da resposta,
o SDK o mascara antes de montar o erro.

## Recursos cobertos

| Recurso                      | Operações                                     |
| ---------------------------- | --------------------------------------------- |
| `mercos.pedidos`             | `list`, `get`, `create`, `update`, `cancel`   |
| `mercos.clientes`            | `list`, `get`, `create`, `update`             |
| `mercos.produtos`            | `list`, `get`, `create`, `update`             |
| `mercos.tabelasPreco`        | `list`, `get`                                 |
| `mercos.produtosTabelaPreco` | `list`, `get`                                 |
| `mercos.condicoesPagamento`  | `list`, `get`                                 |
| `mercos.transportadoras`     | `list`, `get`                                 |
| `mercos.usuarios`            | `list`, `get`                                 |
| `mercos.categorias`          | `list`, `get`, `create`, `update`             |
| `mercos.formasPagamento`     | `list`, `get`, `create`, `update`             |
| `mercos.statusCustom`        | `list`, `get`, `create`, `update`             |
| `mercos.estoque`             | `adjust`, `adjustMany`                        |
| `mercos.tokenStatus()`       | Confere os tokens.                            |

Todo método recebe um objeto de opções como último argumento. Ele tem `timeoutMs` e `signal`, um
`AbortSignal` que cancela a requisição mesmo enquanto ela espera na fila:
`mercos.pedidos.get(55, { signal })`. A chamada cancelada lança o motivo do `signal`, que não é um
`MercosError`.

Pedidos usam a versão 2 da API. `get` por ID só funciona no sandbox: em produção o Mercos
bloqueia essa leitura, e o erro traz uma dica a respeito.

Pedidos, clientes e produtos também têm `getByIntegrationCode` e `updateByIntegrationCode`, que
usam o código do registro no seu sistema (`codigo_pedido_integracao`, `codigo_cliente_integracao`,
`codigo_produto_integracao`) no lugar do ID do Mercos:
`mercos.pedidos.getByIntegrationCode("PED-1")`. O Mercos não diferencia maiúsculas nem acentos no
código, e `null` numa alteração apaga o código. Um código com barra é recusado antes da requisição:
o Mercos o grava, mas a rota responde 404. A documentação não diz se a produção bloqueia a leitura
por código como bloqueia o `get`.

Todo recurso também tem `listPages` e `find`. O `find` lê um registro pela listagem, então
funciona em produção: `mercos.pedidos.find(55, { since: "2026-09-20 00:00:00" })`. Ele devolve
`undefined` quando nenhum registro com esse ID mudou depois de `since`. As requisições são as
mesmas nos dois ambientes, então o sandbox testa o que roda em produção.

`since` e `changedAfter` aceitam um texto ou um `Date`. O texto vai como está. O Mercos grava
`ultima_alteracao` no horário do Brasil, então um `Date` é convertido para esse fuso. A função
`mercosTimestamp(date)` faz a mesma conversão para uso seu.

A resposta da criação de um pedido não traz o total, e o Mercos soma impostos que os itens
enviados não mostram. `mercos.pedidos.createAndRead(pedido)` cria o pedido e o devolve como o
Mercos gravou, achado pela listagem da última hora. Quando o pedido é criado e a leitura falha, o
`MercosError` traz o ID do pedido em `createdId`. O pedido existe, então leia-o com `find` e não
crie de novo.

`statusCustom` são os status personalizados de pedido, os valores do filtro `status_custom`.
`estoque.adjust` define o saldo do produto como `novo_saldo`, não soma nem subtrai. Com o controle
de estoque desligado na conta, o Mercos recusa o ajuste com 422. Nas contas com múltiplos
estoques, `estoque_id` escolhe o estoque; sem ele, o ajuste vai para o estoque padrão.
`estoque.adjustMany` aceita no máximo 5.000 ajustes, o limite do Mercos por requisição desde
dezembro de 2026 (antes, 300), e um ajuste com erro cancela o lote todo.

`produtos.create`, `produtos.update`, `pedidos.create` e `pedidos.update` também aceitam os corpos
de grade que o Mercos documenta nas mesmas rotas. `ProdutoInput` e `PedidoInput` são uniões do
corpo simples com os de grade. Para um produto de grade, `produtos.create` também devolve
`produtos_grade`, o ID e o código de cada filho. O Mercos recusa ajuste de estoque no produto
pai, então são esses os IDs que o `estoque.adjust` aceita.

Os tipos `paths` e `operations` cobrem as 211 operações documentadas.

## Outras rotas

Quatro métodos genéricos alcançam as rotas que não têm recurso com nome. Eles passam pela mesma
fila, pelas mesmas repetições, pela mesma paginação e pelos mesmos erros dos recursos com nome.

```ts
const titulos = mercos.resource("/v1/titulos");
const titulo = { cliente_id: 7, data_vencimento: "2026-01-31", numero_documento: "A-1", valor: 10.5 };
const { id } = await titulos.create(titulo);
if (id !== undefined) await titulos.update(id, { ...titulo, valor: 12 });

for await (const etapa of mercos.list("/v1/funil/{funil_id}/etapas", { params: { funil_id: 3 } })) {
  console.log(etapa.titulo);
}

const { data, headers } = await mercos.request("POST", "/v1/clientes_tabela_preco/liberar_todas", {
  body: { cliente_id: 7 },
});
```

- `resource(path)` devolve `list`, `get`, `create` e `update` para um caminho sem parâmetros. O
  `create` devolve `{ id, data }`, e o `id` é `undefined` nas rotas que não criam um registro
  único, como as de lote.
- `list(path)` percorre qualquer caminho cujo GET devolve uma lista. Aceita `changedAfter`,
  `filters` e `params`, para os trechos `{nome}` do caminho. `listPages(path)` faz o mesmo
  percurso e entrega um array por requisição.
- `request(method, path)` faz uma requisição e devolve `status`, `headers` e `data`.

Um caminho documentado aparece no autocompletar, e o esquema dele tipa os parâmetros, o corpo e
o resultado. Os esquemas são uma reconstrução da documentação e podem estar errados. Para
ignorá-los, passe o caminho como `string`: `mercos.request("PUT", path as string, { body })`. O
mesmo vale para uma rota que o Mercos criar depois.

O corpo vai como JSON, a não ser que seja um `FormData`. A criação e a alteração de notas fiscais
(`/v2/nota_fiscal`) são `multipart/form-data`, com os dados da nota num campo de texto em JSON:

```ts
const body = new FormData();
body.append("arquivo_xml", new Blob([xml], { type: "application/xml" }), "nota.xml");
body.append("arquivo_pdf", new Blob([pdf], { type: "application/pdf" }), "nota.pdf");
body.append("nota_fiscal", JSON.stringify({ numero, serie, chave_acesso, valor, data_emissao, cliente_id }));

const { data } = await mercos.request("POST", "/v2/nota_fiscal", { body });
```

A alteração pede o XML de novo, mesmo para só marcar a nota como excluída, e sem o PDF o Mercos
apaga o que estava guardado. Medido no sandbox em 2026-12-21.

## Verificado no sandbox

Testado em 2026-09-19 contra `sandbox.mercos.com`, onde a documentação era ambígua:

- Um pedido criado pela API nasce como `StatusPedido.Gerado` (`"2"`), não como orçamento. O corpo
  de criação não aceita `status`.
- A condição de pagamento é obrigatória na criação: `condicao_pagamento_id` ou o texto livre
  `condicao_pagamento`. Sem nenhum dos dois, a API responde 422, embora o esquema não marque
  nenhum como obrigatório.
- A data de um campo extra vai como `yyyy-mm-dd`. O `yyyy-dd-mm` da documentação é erro de
  digitação: a API recusa com 422 e informa o formato `%Y-%m-%d`.
- A API nunca cria orçamento. O pedido criado por ela nasce `StatusPedido.Gerado`, e tanto a
  `/v2/pedidos` quanto a `/v1/pedidos` respondem 422 a um campo `status`, na criação e na
  alteração. Orçamento, status `"1"`, só sai das telas do Mercos. Medido em 2026-09-21.
- Na alteração de um pedido, o item com `id` altera aquele item, e o item sem `id` é incluído,
  mesmo que o produto já esteja no pedido. O esquema documentado da alteração não traz o `id` do
  item, e o tipo `PedidoUpdate` traz. O item com `id` e `excluido: true` é excluído, e continua
  vindo na leitura, marcado `excluido: true`. A alteração é parcial: o item que o corpo não cita
  fica como está. Medido por um app que usa o SDK.
- O Mercos soma o IPI do cadastro do produto a cada item do pedido, mesmo quando o item não
  manda `ipi`. Medido em 2026-09-20 por um app que usa o SDK:

  | Item                     | Enviado                  | Subtotal no Mercos | Conta que fecha     |
  | ------------------------ | ------------------------ | ------------------ | ------------------- |
  | IPI 5%, tipo `P`         | 3 × 400, desconto 10%    | 1134               | 3 × 360 × 1,05      |
  | IPI 12,50, tipo `V`      | 4 × 200, desconto 10%    | 770                | 4 × 180 + 4 × 12,50 |
  | Sem IPI                  | 2 × 150                  | 300                | 2 × 150             |

  O IPI percentual incide depois do desconto. O IPI em valor fixo é por unidade, e o desconto
  não o reduz. O arredondamento para centavos acontece no subtotal do item. Uma tela que soma só
  preço, quantidade e desconto mostra menos que o total real, então leia o pedido de volta.
- O `st` do cadastro do produto não entrou no pedido: os itens voltaram com `st: 0`. O motivo é
  desconhecido.
- Na leitura, um valor ausente vem como `null`, `0` ou `""`, conforme o campo, e às vezes de mais de
  um jeito no mesmo campo: `status_custom_id: null`, `transportadora_id: 0`, e `cliente_cnpj` ora
  `null`, ora `""`. O SDK nunca reescreve os dados da resposta, então trate `null` e `""` como
  ausência. Um `0` só significa ausência num campo de ID: em estoque, preço ou frete, é zero mesmo.
  Medido de novo em 2026-12-21.
- A documentação escreve `alterado_apos` como `2024-04-10T15:45:00`. A maioria das rotas aceita, e
  a `/v1/divisoes` responde 422: ela exige o espaço, `2024-04-10 15:45:00`. Todas as rotas que o
  sandbox tem aceitaram o espaço, então o SDK sempre manda assim, e troca o `T` do seu texto por
  um espaço.
- A API não tem rota para os dados da própria empresa, como logotipo ou CNPJ. O pedido traz
  `representada_id`, `representada_nome_fantasia` e `representada_razao_social`, e o
  `token_auth_status` responde com o corpo vazio.
- O Mercos grava `ultima_alteracao` no horário do Brasil. Em 2026-09-20, uma alteração feita
  às 00:12 UTC voltou marcada como 21:12.
- Quantidade fracionada, como 1,5, e item sem `tabela_preco_id` são aceitos.
- Um 401 de token recusado vem como texto puro com `Content-Type: text/html`, e o 429 é checado
  antes da autenticação. Só o 200 de corpo vazio em `/v1/token_auth_status` prova que o token vale.
- Não há caminho para o status `"1"` (Orçamento) pela API, confirmado pelo suporte do Mercos como
  limitação (2026-09-22): `status` dá 422 na v1 e na v2, `POST
  /v1/pedidos/{id}/status` só troca o `status_custom_id`, e rotas adivinhadas respondem 404.
  O que funciona é o caminho híbrido, medido em 2026-09-25: a tela cria o rascunho e o
  `PUT /v2/pedidos/{id}` preenche cliente, itens e condição sem tirar o status `"1"`. A API
  também edita um orçamento existente sem convertê-lo.
- Para descobrir campos não documentados sem criar nada: mandar os candidatos junto com uma
  chave-sentinela inválida. A v2 lista todos os atributos inválidos numa mensagem; a v1 dá um erro
  por chave. O candidato que não aparece é aceito.
- `POST /v1/campos_extras` aceita `tipo: "1"` (data), embora a página fale só em lista.
- A leitura por ID devolve um objeto em todas as rotas que o SDK cobre, mesmo onde a documentação
  exemplifica uma lista (`produtos`, `tabelas_preco`, `produtos_tabela_preco`). Fora delas,
  `/v1/variacoes/{id}` devolve uma lista com uma variação. Medido em 2026-12-21.
- A lista e a leitura por ID devolvem os mesmos campos. Medido em 2026-12-21, nos 19 recursos que
  tinham registro no sandbox. As páginas documentam partes diferentes: em pedidos, a da lista não tem
  `itens`, e a da leitura por ID não tem os campos do cliente. Os tipos do SDK têm todos, nas duas.
- O sandbox responde a cerca de 1 requisição a cada 5,5 s antes do 429; daí o `minIntervalMs`.

Em 2026-12-21, depois que a documentação ganhou códigos de integração, impostos da reforma
tributária e múltiplos estoques:

- As leituras já trazem `codigo_pedido_integracao`, `codigo_cliente_integracao` e
  `codigo_produto_integracao`, e cada item de pedido traz `is`, `cbs`, `ibs`, `icms`, `base_icms`
  e `valor_icms`. Nesta conta, todos vêm `null`. `saldos_por_estoque` e o `estoque_id` do item
  não vêm, porque a conta não tem múltiplos estoques: `GET /v1/estoques` responde 412, "recurso
  não autorizado para o plano desta empresa".
- A leitura por código não diferencia maiúsculas nem acentos: `SDK-PROBE-ACAO 1` achou o pedido
  gravado com `sdk-probe-ação 1`. Espaço e acento passam codificados no caminho. Um código com
  barra é gravado, mas `%2F` no caminho dá 404 em HTML. Um código que ninguém tem dá 404 em JSON,
  `{"mensagem":"Pedido inexistente."}`. O `PUT` por código responde 200 com `id`, `numero` e
  `itens`, como o `PUT` por ID.
- `PUT /v1/clientes/{id}` não é parcial: sem `razao_social` e `tipo`, responde 412, como o esquema
  marca. O de produtos também não: sem `nome`, responde 412, por ID e por código, embora a página
  da rota por código diga para enviar só o que muda. O `PUT /v2/pedidos/{id}` com só
  `codigo_pedido_integracao` é aceito.
- A leitura de um produto por código devolve um objeto, embora a página mostre uma lista.
- `GET /v1/pedidos/{id}/status` devolve uma lista, com cada status personalizado que o pedido teve. A
  página mostra um objeto.
- A criação e a alteração de um produto aceitam `null` nos campos opcionais, como `saldo_estoque`,
  `preco_minimo` e `unidade`. Na leitura, os de texto voltam `""`, o `st` volta `0` e os outros, `null`.
- Num pedido, `observacoes`, `data_emissao` e `condicao_pagamento` não aceitam `null`: a API responde
  422, "O tipo NoneType é inválido". Já `valor_frete`, `transportadora_id`, `tipo_pedido_id` e
  `data_criacao` aceitam. Tire os três primeiros do corpo quando a leitura os trouxer `null`.

## Desenvolvimento

```sh
pnpm install
pnpm verify   # lint, checagem de tipos, lint da especificação e testes
pnpm build    # emite dist/
```

Os tipos em `src/generated/` saem de `spec/mercos-openapi.json`, que por sua vez é montado a
partir dos fragmentos OpenAPI embutidos em cada página da documentação:

```sh
pnpm spec            # baixa as páginas, junta, gera os tipos e as fixtures
pnpm spec:fetch -- --refresh   # ignora o cache local em .cache/docs
```

`pnpm spec:lint` confere que o arquivo montado é um
OpenAPI estruturalmente válido, e faz parte do `pnpm verify`. `pnpm spec:check` pergunta ao site da
documentação, com duas requisições, se o Mercos mudou algo desde o último `pnpm spec`: compara a
data em que o Mercos salvou o arquivo OpenAPI e o hash do índice `llms.txt` com
`spec/upstream.json`. Sai com 1 quando mudou.

Correções manuais da especificação ficam em `spec/patches.json`, cada uma com o motivo. Rodar
`pnpm spec` de novo e olhar o `git diff` mostra o que mudou na API.

O script de junção também conserta defeitos que se repetem nas páginas. Quando a página
declara um objeto e o próprio exemplo mostra uma lista, ou o contrário, vale o exemplo. Quando duas
páginas documentam a mesma rota com corpos diferentes, os corpos viram um `oneOf` só. Quando a
descrição de um campo diz que o Mercos devolve ou aceita `null`, ou o exemplo da página mostra um, o
campo passa a aceitar `null`. Quando a lista e a leitura por ID declaram campos diferentes, as duas ficam
com todos. E o nome de um campo perde o acento ou o espaço que a página põe a mais.

Os testes usam um `fetch` falso e um relógio falso, sem rede. As fixtures vêm dos exemplos da
documentação pública.

Uma segunda suíte roda contra o sandbox de verdade. Ela se pula sozinha se as duas variáveis não
existirem, e cancela o pedido que cria:

```sh
MERCOS_APPLICATION_TOKEN=... MERCOS_COMPANY_TOKEN=... pnpm test:live
```

## Publicação

1. Escreva as mudanças sob um título `## Unreleased` no `CHANGELOG.md`, e faça o commit.
2. Rode `pnpm release patch`, ou `minor`, ou `major`, ou uma versão exata. Ele ajusta a versão,
   troca o título pela versão e pela data, roda o `pnpm verify`, faz o commit, cria a tag e envia
   o branch e a tag juntos. Com `--dry-run` ele só mostra os passos.
3. Aprove a versão no npmjs.com, na fila de staging do pacote. Com duas versões na fila, aprove
   na ordem das versões: a `latest` segue a última aprovação.

A tag enviada dispara o workflow de release. Ele envia a versão para o staging do npm, com
atestado de procedência, e cria a release no GitHub a partir da entrada do changelog. Ela só
fica instalável depois da aprovação, que exige 2FA. Nenhum token do npm fica guardado: no
npmjs.com, o pacote lista este repositório e o `release.yml` como publicador confiável.

## Licença

[MIT](./LICENSE)
