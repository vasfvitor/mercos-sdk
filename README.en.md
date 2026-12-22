# mercos-sdk

An **unofficial** TypeScript SDK for the [Mercos integration API](https://docs.mercos.com).
Mercos is a Brazilian B2B ordering platform. The SDK uses native `fetch`, with no runtime
dependencies. It handles 429 responses and pagination, the two behaviors that the
[Mercos approval review](https://docs.mercos.com/reference/homologação) checks before it grants
production access.

[Versão em português](./README.md)

> This project has no affiliation with Mercos. The types come from the public documentation
> and can differ from how the API behaves.

## Install

```sh
npm install mercos-sdk
```

The SDK requires Node 22 or later. It also runs on Deno, Bun, and Cloudflare Workers, because
it depends only on `fetch`, `URLSearchParams`, and `AbortSignal`.

## Usage

Method names are in English. Resource names, field names, and filter names stay in
Portuguese, exactly as the API spells them.

```ts
import { collect, createMercos, MercosError, StatusPedido } from "mercos-sdk";

const mercos = createMercos({
  applicationToken: process.env.MERCOS_APPLICATION_TOKEN!,
  companyToken: process.env.MERCOS_COMPANY_TOKEN!,
  environment: "sandbox", // or "production", after the approval review
});

await mercos.tokenStatus();

// Pagination happens inside the iterator.
for await (const cliente of mercos.clientes.list({ changedAfter: "2024-01-01 00:00:00" })) {
  console.log(cliente.id, cliente.razao_social);
}

const quotes = await collect(mercos.pedidos.list({ filters: { status: StatusPedido.Orcamento } }));

// The ID comes from the MeusPedidosID header.
try {
  const { id, numero, itens } = await mercos.pedidos.create({
    cliente_id: 7172892,
    data_emissao: "2024-10-31",
    condicao_pagamento: "30 days",
    itens: [{ produto_id: 19176097, quantidade: 20, preco_tabela: 48.6 }],
  });
} catch (error) {
  if (error instanceof MercosError && error.kind === "validation") {
    for (const { campo, mensagem } of error.fieldErrors) console.error(campo, mensagem);
  }
}
```

## Server-side only

The Mercos API rejects CORS preflight requests, so it doesn't work from a browser. The two
tokens also grant full access to the account and must never reach the client. The SDK refuses
to start when it detects a browser. Call it from your backend, and expose to the browser only
the routes that your app needs.

## Behavior

### Throttling

The Mercos request limit is global across all routes. For that reason, each client that
`createMercos` returns sends one request at a time, even when you start several in parallel.
On a 429 response, the SDK waits for the reported `tempo_ate_permitir_novamente` plus half a
second, and then sends the request again. The queue stays paused during the wait. The 429
also carries `limite_de_requisicoes`; in the sandbox on 2026-12-21 it was 1, with a 5-second wait.

Two limits hand control back to you, with a `MercosError` whose `kind` is `"rate_limit"` and
a `retryAfterSeconds` field:

| Option           | Default | Meaning                                              |
| ---------------- | ------- | ---------------------------------------------------- |
| `maxRetries`     | 5       | Retries of the same request after a 429 response.    |
| `maxWaitSeconds` | 60      | Longest wait accepted for a single 429, in seconds.  |

Use one client per token pair in a process. Two clients don't share a queue.

The `minIntervalMs` option sets the shortest time between the starts of two requests. It
defaults to 0. On 2026-09-20 the sandbox account allowed one request about every 5.5 seconds.
Six reads in a row got five 429 responses with no interval, and none with 5500 ms or more. The
spaced run was also faster, 28 seconds against 33, and sent half the requests. The limit of a
production account may differ, so measure it with `onAttempt` before you choose a value.

### Observing requests

The `onAttempt` option is called after every HTTP attempt, retries included. Use it for the
request log that the Mercos approval review asks for, or for metrics.

```ts
const mercos = createMercos({
  applicationToken,
  companyToken,
  minIntervalMs: 6000,
  onAttempt({ method, route, status, attempt, durationMs, retryInSeconds }) {
    console.log(method, route, status, `attempt ${attempt}`, `${durationMs} ms`, retryInSeconds ?? "");
  },
});
```

The event has `method`, `path` as sent, `route` with each numeric segment as `{id}`, `attempt`
starting at 1, `status`, `durationMs`, and `retryInSeconds` when another attempt follows. On a
429, `requestLimit` has the `limite_de_requisicoes`. The `status` is `undefined` for a network
failure or a timeout, and `error` says which of the two it was. The event has no body, query, or
header, so logging it can't leak a token or customer data. An error that the function throws is
ignored.

### Timeouts and transient failures

Every attempt has a time limit, 30 seconds by default. A request that never answers would
otherwise hold the queue, and every later call with it. When the limit passes, the call fails
with a `MercosError` whose `kind` is `"timeout"`. Set `timeoutMs` in `createMercos`, or for one
call: `mercos.pedidos.get(55, { timeoutMs: 5000 })`. Zero turns the limit off.

A read (`GET`) that fails on the network, times out, or gets a 502, 503, or 504 is sent again
up to twice. The first retry waits 1 second and the second waits 2. A write is never sent again: the first attempt may
have created the order even though no response arrived. Setting `maxRetries` to 0 also turns
these retries off.

### Pagination

Mercos lists are incremental. The cursor is `alterado_apos`, and the
`MEUSPEDIDOS_LIMITOU_REGISTROS` header with a value of 1 signals more pages. The iterator:

- Uses the second-highest distinct `ultima_alteracao` on the page as the next cursor, sent
  back as the server wrote it. That field has one-second resolution, and a page can end in the
  middle of a second. With the step back, the next page reads the last second again in full,
  whether the server treats `alterado_apos` as strict or inclusive.
- Drops the records that come back repeated because of that step back.
- Throws an error whose `kind` is `"pagination"` when the server promises more pages and
  the whole page shares one `ultima_alteracao` value, because no earlier value exists to
  step back to. For orders, a larger `registros_por_pagina` value usually fixes it.

For incremental sync, store the highest `ultima_alteracao` that you received and pass it as
`changedAfter` on the next run.

Without `changedAfter`, the list has everything, including the deleted records, which come with
`excluido: true`. Check that field. The SDK asks from `2000-01-01 00:00:01`, one second after the date
that Mercos shows for a first load. With the exact date, `2000-01-01 00:00:00`, some routes hide the
deleted records: on 2026-12-21, `/v1/funil`, `/v1/nota_fiscal`, and `/v2/nota_fiscal` did, and
products, customers, and categories didn't. On products and customers, `filters: { excluido: false }`
leaves the deleted ones out, and `true` brings only them.

`listPages` does the same walk as `list` and yields one array per request, with the repeats
already dropped. Use it to save progress after each page.

### Errors

Every error that the SDK throws is a `MercosError`. The `kind` field says what happened:

| `kind`                | When                                                            |
| --------------------- | --------------------------------------------------------------- |
| `auth`                | 401 or 403: missing, invalid, or unauthorized tokens.           |
| `validation`          | 400, 412, or 422. See `fieldErrors`.                            |
| `not_found`           | 404.                                                            |
| `rate_limit`          | 429 beyond the configured limits.                               |
| `server`              | 5xx.                                                            |
| `network`             | The `fetch` call failed. The original error is in `cause`.      |
| `timeout`             | No response within `timeoutMs`.                                 |
| `unexpected_response` | A response outside the contract, such as a 201 with no header.  |
| `pagination`          | The cursor didn't advance.                                      |
| `config`              | Invalid use of the SDK, refused before any request.             |
| `http`                | Any other error status, such as 405.                            |

The API returns `erros` in four different formats depending on the route. The SDK normalizes
all of them into `fieldErrors: { campo?: string; mensagem: string }[]`.

Tokens never appear in error messages. If the API echoes a token in a response body, the SDK
masks it before it builds the error.

## Covered resources

| Resource                     | Operations                                    |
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
| `mercos.tokenStatus()`       | Checks the tokens.                            |

Every method takes an options object as its last argument. It holds `timeoutMs` and `signal`,
an `AbortSignal` that cancels the request even while it waits in the queue:
`mercos.pedidos.get(55, { signal })`. A cancelled call throws the reason of the `signal`, which isn't a
`MercosError`.

Orders use version 2 of the API. The `get` method works only in the sandbox. In production,
Mercos blocks reads by identifier, and the error carries a hint about it.

Orders, customers, and products also have `getByIntegrationCode` and `updateByIntegrationCode`.
They take the record's code in your own system (`codigo_pedido_integracao`,
`codigo_cliente_integracao`, `codigo_produto_integracao`) in place of the Mercos ID:
`mercos.pedidos.getByIntegrationCode("PED-1")`. Mercos ignores case and accents in the code, and
`null` in an update clears it. A code with a slash is refused before the request: Mercos saves
it, but the route answers 404. The documentation doesn't say whether production blocks the read
by code as it blocks `get`.

Every resource also has `listPages` and `find`. The `find` method reads one record through the
list, so it works in production: `mercos.pedidos.find(55, { since: "2026-09-20 00:00:00" })`. It
returns `undefined` when no record with that ID changed after `since`. It sends the same
requests in both environments, so the sandbox tests what production runs.

`since` and `changedAfter` take a string or a `Date`. A string goes out as it is. Mercos writes
`ultima_alteracao` in Brazilian time, so a `Date` is converted to that zone. The
`mercosTimestamp(date)` function does the same conversion for your own use.

The response to an order create has no total, and Mercos adds taxes that the sent items don't
show. `mercos.pedidos.createAndRead(pedido)` creates the order and returns it as Mercos saved
it, found through the list of the last hour. When the order is created and the read fails, the
`MercosError` has the order's ID in `createdId`. The order exists, so read it with `find` and
don't create it again.

The `statusCustom` resource holds the custom order statuses, the values of the `status_custom`
filter. The `estoque.adjust` method sets the product's balance to `novo_saldo`. It doesn't add or
subtract. When the account has stock control turned off, Mercos refuses the adjustment with 422.
In accounts with several warehouses, `estoque_id` picks one; without it, the adjustment goes to
the default warehouse. The `estoque.adjustMany` method takes at most 5,000 adjustments, the
Mercos limit for one request since December 2026 (300 before), and one bad adjustment cancels
the whole batch.

`produtos.create`, `produtos.update`, `pedidos.create`, and `pedidos.update` also take the grid
bodies that Mercos documents on the same routes. `ProdutoInput` and `PedidoInput` are unions of
the plain body and the grid ones. For a grid product, `produtos.create` also returns
`produtos_grade`. That list has each child's ID and code. Mercos refuses a stock adjustment on
the parent, so those are the IDs that `estoque.adjust` takes.

The `paths` and `operations` types cover the 211 documented operations.

## Other routes

Four generic methods reach the routes that have no named resource. They go through the same
queue, retries, pagination, and errors as the named resources.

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

- `resource(path)` returns `list`, `get`, `create`, and `update` for a path with no parameters.
  Its `create` returns `{ id, data }`. The `id` is `undefined` on routes that create no single
  record, such as the batch routes.
- `list(path)` walks any path whose GET returns a list. It takes `changedAfter`, `filters`, and
  `params` for the `{name}` segments of the path. `listPages(path)` does the same walk and gives
  one array per request.
- `request(method, path)` sends one request and returns `status`, `headers`, and `data`.

A documented path completes in the editor, and its schema types the parameters, the body, and
the result. The schemas are a reconstruction of the documentation and can be wrong. To skip
them, type the path as a `string`: `mercos.request("PUT", path as string, { body })`. The same
goes for a route that Mercos adds later.

A body goes out as JSON, unless it's a `FormData`. Creating and updating an invoice
(`/v2/nota_fiscal`) takes `multipart/form-data`, with the invoice data in a text field, as JSON:

```ts
const body = new FormData();
body.append("arquivo_xml", new Blob([xml], { type: "application/xml" }), "nota.xml");
body.append("arquivo_pdf", new Blob([pdf], { type: "application/pdf" }), "nota.pdf");
body.append("nota_fiscal", JSON.stringify({ numero, serie, chave_acesso, valor, data_emissao, cliente_id }));

const { data } = await mercos.request("POST", "/v2/nota_fiscal", { body });
```

An update needs the XML again, even to only mark the invoice as deleted, and without the PDF
Mercos removes the stored one. Measured in the sandbox on 2026-12-21.

## Verified in the sandbox

Tested on 2026-09-19 against `sandbox.mercos.com`, where the documentation was ambiguous:

- An order created through the API starts as `StatusPedido.Gerado` (`"2"`), not as a quote. The
  create body doesn't accept `status`.
- The payment condition is required on create: either `condicao_pagamento_id` or the free-text
  `condicao_pagamento`. Without one of them the API responds 422, even though the schema marks
  neither as required.
- The date of an extra field goes as `yyyy-mm-dd`. The `yyyy-dd-mm` in the documentation is a
  typo: the API rejects it with 422 and names the format `%Y-%m-%d`.
- The API never creates a quote. An order created through it starts as `StatusPedido.Gerado`,
  and both `/v2/pedidos` and `/v1/pedidos` answer 422 to a `status` field. That holds for the
  create and for the update. A quote, status `"1"`, comes only from the Mercos screens. Measured on 2026-09-21.
- In an order update, an item with its `id` changes that item, and an item with no `id` is added,
  even when the product is already in the order. The documented schema of the update leaves the
  item `id` out, and the `PedidoUpdate` type has it. An item with `id` and `excluido: true` is
  removed, and still comes back on a read, marked `excluido: true`. The update is partial: an
  item that the body doesn't name stays as it is. Measured by an app that uses the SDK.
- Mercos adds the IPI of the product record to each order item, even when the item sends no
  `ipi`. Measured on 2026-09-20 by an app that uses the SDK:

  | Item                     | Sent                     | Subtotal in Mercos | How it adds up      |
  | ------------------------ | ------------------------ | ------------------ | ------------------- |
  | IPI 5%, type `P`         | 3 × 400, 10% discount    | 1134               | 3 × 360 × 1.05      |
  | IPI 12.50, type `V`      | 4 × 200, 10% discount    | 770                | 4 × 180 + 4 × 12.50 |
  | No IPI                   | 2 × 150                  | 300                | 2 × 150             |

  A percent IPI applies after the discount. A fixed IPI is per unit, and the discount doesn't
  reduce it. Rounding to cents happens on the item subtotal. A screen that adds up only price,
  quantity, and discount shows less than the real total, so read the order back.
- The `st` of the product record didn't enter the order: the items came back with `st: 0`. The
  reason is unknown.
- On a read, an absent value comes as `null`, `0`, or `""`, depending on the field, and sometimes in
  more than one way in the same field: `status_custom_id: null`, `transportadora_id: 0`, and
  `cliente_cnpj` either `null` or `""`. The SDK never rewrites the response data, so treat `null` and
  `""` as absent. A `0` means absent only in an ID field: in stock, prices, or freight, it is a real
  zero. Measured again on 2026-12-21.
- The documentation writes `alterado_apos` as `2024-04-10T15:45:00`. Most routes take that, and
  `/v1/divisoes` answers 422 to it: it demands the space, `2024-04-10 15:45:00`. Every route that
  the sandbox has took the space, so the SDK always sends it, and turns a `T` in your string into
  one.
- The API has no route for the company's own data: no logo and no CNPJ. An order carries
  `representada_id`, `representada_nome_fantasia`, and `representada_razao_social`, and
  `token_auth_status` answers with an empty body.
- Mercos writes `ultima_alteracao` in Brazilian time. On 2026-09-20 a change made at 00:12 UTC
  came back stamped 21:12.
- A fractional quantity, such as 1.5, and an item with no `tabela_preco_id` are accepted.
- A 401 for a rejected token comes as plain text with `Content-Type: text/html`, and the 429 is checked
  before the authentication. Only the 200 with an empty body from `/v1/token_auth_status` proves that the
  token is good.
- The API has no way to status `"1"` (a quote), which Mercos support confirmed as a limitation on
  2026-09-22: `status` gets a 422 on v1 and v2, `POST /v1/pedidos/{id}/status` changes only the
  `status_custom_id`, and guessed routes answer 404. What works is the mixed way, measured on 2026-09-25:
  the Mercos screens create the draft, and `PUT /v2/pedidos/{id}` fills in the customer, the items, and
  the payment condition, and leaves the status at `"1"`. The API also edits an existing quote without
  converting it.
- To find undocumented fields without creating anything, send the candidates along with a key that is
  certain to be invalid. The v2 routes list every invalid attribute in one message, and the v1 routes give
  one error per key. A candidate that isn't listed is accepted.
- `POST /v1/campos_extras` takes `tipo: "1"` (a date), although the page talks only about lists.
- The read by ID returns one object on every route that the SDK covers, even where the documentation shows
  a list (`produtos`, `tabelas_preco`, `produtos_tabela_preco`). Outside of them, `/v1/variacoes/{id}`
  returns a list with one variation. Measured on 2026-12-21.
- The list and the read by ID return the same fields. Measured on 2026-12-21, on the 19 resources that had
  a record in the sandbox. The pages document different parts: for orders, the one of the list has no
  `itens`, and the one of the read by ID has no customer fields. The types of the SDK have all of them, in
  both.
- The sandbox answers about one request every 5.5 s before a 429, which is why `minIntervalMs` exists.

On 2026-12-21, after the documentation gained integration codes, the tax reform taxes, and
multiple warehouses:

- Reads already carry `codigo_pedido_integracao`, `codigo_cliente_integracao`, and
  `codigo_produto_integracao`, and each order item carries `is`, `cbs`, `ibs`, `icms`,
  `base_icms`, and `valor_icms`. In this account they are all `null`. `saldos_por_estoque` and
  the item's `estoque_id` are absent, because the account has no multiple warehouses:
  `GET /v1/estoques` answers 412, "recurso não autorizado para o plano desta empresa".
- The read by code ignores case and accents: `SDK-PROBE-ACAO 1` found the order saved with
  `sdk-probe-ação 1`. Spaces and accents pass encoded in the path. A code with a slash is saved,
  but `%2F` in the path gets an HTML 404. A code nobody has gets a JSON 404,
  `{"mensagem":"Pedido inexistente."}`. The `PUT` by code answers 200 with `id`, `numero`, and
  `itens`, like the `PUT` by ID.
- `PUT /v1/clientes/{id}` isn't partial: without `razao_social` and `tipo` it answers 412, as the
  schema marks. Neither is the one for products: without `nome` it answers 412, by ID and by code,
  although the page of the route by code says to send only what changes. `PUT /v2/pedidos/{id}`
  with only `codigo_pedido_integracao` is accepted.
- The read of a product by code returns one object, although the page shows a list.
- `GET /v1/pedidos/{id}/status` returns a list, with each custom status that the order had. The page
  shows one object.
- A create and an update of a product take `null` in the optional fields, such as `saldo_estoque`,
  `preco_minimo`, and `unidade`. On a read, the text ones come back as `""`, `st` as `0`, and the others as
  `null`.
- In an order, `observacoes`, `data_emissao`, and `condicao_pagamento` don't take `null`: the API answers
  422, "O tipo NoneType é inválido". `valor_frete`, `transportadora_id`, `tipo_pedido_id`, and
  `data_criacao` do. Take the first three out of the body when a read brings them as `null`.

## Development

```sh
pnpm install
pnpm verify   # lint, type check, specification lint, and tests
pnpm build    # emits dist/
```

The types in `src/generated/` come from `spec/mercos-openapi.json`. The scripts assemble that
file from the OpenAPI fragments that each documentation page embeds:

```sh
pnpm spec            # fetch the pages, merge, generate the types and the fixtures
pnpm spec:fetch -- --refresh   # ignore the local cache in .cache/docs
```

`pnpm spec:lint` checks that the merged file is a
structurally valid OpenAPI document, and it's part of `pnpm verify`. `pnpm spec:check` asks the
documentation site, with two requests, whether Mercos changed anything since the last
`pnpm spec`: it compares the date Mercos saved its OpenAPI file and the hash of the `llms.txt`
index with `spec/upstream.json`. It exits with 1 when it did.

Manual fixes to the specification live in `spec/patches.json`, each with its reason. To see
what changed in the API, run `pnpm spec` again and read the `git diff` output.

The merge script also repairs flaws that repeat across the pages. When a page declares an
object and its own example shows a list, or the reverse, the example wins. When two pages
document the same route with different bodies, the bodies become one `oneOf`. When the
description of a field says that Mercos returns or takes `null`, or the example of the page has one,
the field accepts `null`. When the list and the read by ID declare different fields, both get all of
them. And the name of a field loses an accent or a space that the page adds.

The tests use a fake `fetch` and a fake clock, with no network access. The fixtures come from
the examples in the public documentation.

A second suite runs against the real sandbox. It skips itself unless both variables exist, and
it cancels the order that it creates:

```sh
MERCOS_APPLICATION_TOKEN=... MERCOS_COMPANY_TOKEN=... pnpm test:live
```

## Releasing

1. Write the changes under a `## Unreleased` heading in `CHANGELOG.md`, and commit.
2. Run `pnpm release patch`, or `minor`, or `major`, or an exact version. It sets the version,
   turns the heading into the version and the date, runs `pnpm verify`, commits, tags, and pushes
   the branch and the tag together. Add `--dry-run` to see the steps only.
3. Approve the version on npmjs.com, in the package's staging queue. With two versions in the
   queue, approve them in version order: `latest` follows the last approval.

The pushed tag starts the release workflow. It stages the version on npm with a provenance
statement, and it creates the GitHub release from the changelog entry. Nobody can install
it until the approval, which requires two-factor authentication. The workflow stores no npm
token: on npmjs.com, the package lists this repository and `release.yml` as its trusted
publisher.

## License

[MIT](./LICENSE)
