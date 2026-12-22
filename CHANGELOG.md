# Changelog

This project follows [semantic versioning](https://semver.org/).

## 0.9.0 - 2026-12-22

One record of each of 19 resources was read by ID from the sandbox on 2026-12-21, and every response
example was checked against its own schema.

- **Changed in the types:** more fields can be `null`, because the example of the page has it. Code that
  reads one of them as a plain value stops compiling and needs a check:
  - Orders: `observacoes`. Mercos refuses that `null` in a write, so take it out of the body.
  - Customers: `valor_data`, `valor_arquivo`, and `valor_decimal` of an extra field, as the sandbox returned.
  - `/v1/titulos`: `data_pagamento`, `numero_parcela`, `numero_documento`, and `link_pdf`.
  - `/v1/funil/{funil_id}/oportunidades`: `pedido_id`, `motivo_perda_id`, `observacao_resultado`, and
    `codigo_oportunidade_integracao`.
  - `/v1/configuracoes_icms_st`: `valor_mva` and `preco_considerado_no_calculo`.
  - `/v1/variacoes`: `cor` of an item.
- **Changed in the types:** `/v1/variacoes/{id}` and `/v1/pedidos/{id}/status` return a list, and the types
  said one record.
- **Changed in the types:** `itens_variacoes_ids` of a grid product is a list of numbers, not of objects,
  and `valor_decimal` of a customer's extra field is a number, not a string.
- Fixed in the types: the list and the read by ID have the same fields, on every resource.
- Fixed in the types: a write takes `null` where the sandbox took it, so more of what was read goes back:
  - Products: `unidade`, `observacoes`, `preco_minimo`, `saldo_estoque`, `multiplo`, `peso_bruto`,
    `largura`, `altura`, `comprimento`, `codigo_ncm`, and `quantidade_itens_na_unidade`.
  - Customers: `cnpj`, `nome_fantasia`, `rua`, and `numero`.
  - Orders: `data_criacao`, `tipo_pedido_id`, `transportadora_id`, and `valor_frete`.
  - `/v1/titulos`: `data_pagamento`, `link_pdf`, and `numero_parcela`. `/v1/transportadoras`: `estado`.
- Fixed in the types: an update of `/v1/campos_extras` needs no `tipo`, and one of
  `/v1/campos_extras_cliente` doesn't take it.
- Added to the types: `numero_parcela` in a write of `/v1/titulos`, `slug` in `/v1/politicas_comerciais`,
  and `campo_id` of an item in `/v1/campos_extras_cliente`. `excluido`, in an update of `/v1/promocoes`,
  loses the accent that the page has in it.
- An invalid `Date` in `changedAfter`, `since`, or `mercosTimestamp` throws a `MercosError` of kind
  `config`. Before, it threw a `RangeError`.
- Fixed in the descriptions: `excluido: true`, in the filters of products and customers, lists only the
  deleted ones. The description said that it included them.
- The READMEs list the `http` kind of error, and say that a cancelled call throws the reason of its
  `signal`. The English one has the six notes about the sandbox that only the Portuguese one had.

## 0.8.0 - 2026-12-21

- **Changed:** a list with no `changedAfter` returns the deleted records on every route, with
  `excluido: true`. Before, `/v1/funil`, `/v1/nota_fiscal`, and `/v2/nota_fiscal` left them out, and
  other routes didn't. The SDK now asks from `2000-01-01 00:00:01`, because those three hide the deleted
  records from `00:00:00`. Check `excluido` if you list them with no date.

All 44 list routes with no path parameter were read from the sandbox on 2026-12-21. In the 16 that
returned records, and in `/v1/nota_fiscal`, these are the types that didn't match:

- **Changed in the types:** 20 more fields can be `null`. Code that reads one of them as a plain value
  stops compiling and needs a check.
  - Customers: `nome_fantasia`, `rua`, and `numero`.
  - `/v1/configuracoes_icms_st`: `nome_excecao_fiscal`, `valor_pmc`, and `reducao_de_base`.
  - `/v1/pedidos`: `tipo_pedido_id`, `condicao_pagamento`, `data_criacao`, `valor_decimal` of an extra
    field, and all eight fields of `endereco_entrega`.
  - `/v1/nota_fiscal`: `pedido_id` and `link_pdf`.
- Fixed in the types: `itens_variacoes_nomes` of a grid product has the variation names of the account.
  Before, a read had only `cor` and `tamanho`.
- Fixed in the types: `/v1/nota_fiscal` returns a list, so `mercos.list("/v1/nota_fiscal")` has a type.
- Fixed in the types: a list of orders and a read by ID return the same fields, and `mercos.list` and
  `mercos.request` now have all of them on `/v2/pedidos`. Before, only the `Pedido` type did.
- Added to the types, because Mercos returns them and some page leaves them out:
  - Orders: `pedido_origem_id` and `contato_nome`, and `produto_codigo`, `produto_nome`,
    `grupo_grades`, and `produto_agregador_id` of an item.
  - Payment conditions and price tables: `representada_id`.
  - `/v1/campos_extras`: `id`, `excluido`, and `ultima_alteracao` in the read by ID.
- Fixed in the types: two pages have a space or a tab at the end of a field name, and the types copied
  it. The names are now `ordem`, of an item in an update of `/v1/variacoes`, and `exibir_para_cliente`,
  in the list of `/v1/campos_extras`.
- Fixed in the types of what goes out, which refused the examples of the pages:
  - An order item takes `preco_liquido`, in a create and in an update.
  - `/v1/variacoes`: an item in an update takes `id` and `nome`, and its `ordem` is a number.
  - `/v1/funil/{funil_id}/motivos_de_perda` and `/oportunidades`: an update needs only the `id` and what
    changes. `/v1/produtos_tabela_preco_em_lote`: a new link needs no `id`.
  - `condicoes_pagamento_liberadas` is a list of IDs, `excluido` of a customer's extra field is a boolean,
    and `preco_minimo` is a number in every product body.
  - `obrigatorio` in a new extra field, and `excluido` in an update of `/v1/faturamento`.
- Fixed in the READMEs: the first order example has the payment condition that Mercos requires, and the
  receivables example compiles. An absent value can also come as `null`, which the READMEs denied.

## 0.7.0 - 2026-12-21

- A `FormData` body goes out as `multipart/form-data`, in the generic methods. Invoices
  (`POST` and `PUT` on `/v2/nota_fiscal`) take only that, and now work through the SDK. Their types
  ask for a `FormData`: before, they took anything, and the SDK sent JSON.
- Fixed in the types of the generic methods: `pedido_id` and `link_pdf` of an invoice can be `null`.
- `onAttempt` reports `requestLimit` on a 429: the `limite_de_requisicoes` that Mercos sends.

## 0.6.0 - 2026-12-21

- Fixed in the types: `ProdutoInput` and `ProdutoUpdate` now take `null` in `ipi`, `st`, and
  `comissao`, which is how the documentation says to send a product with none of them.
- Fixed in the types: `tabela_preco_id` of an order item takes `null` in a write, which the page says
  is the value for the standard price.
- **Changed in the types:** 40 fields that Mercos can return as `null` now say so. Code that reads
  one of them as a plain value stops compiling and needs a check. Before, it compiled and could
  fail when it ran. The documentation says it of `data_emissao`, `tipo_pedido_id`, `status_b2b`, and
  `transportadora_id`, and the sandbox returned `null` in the others on 2026-12-21:
  - Orders: `data_emissao`, `data_criacao`, `tipo_pedido_id`, `transportadora_id`, `valor_frete`,
    `condicao_pagamento`, `status_custom_id`, `status_b2b`, `cupom_de_desconto`,
    `cliente_nome_fantasia`, `cliente_cnpj`, `cliente_inscricao_estadual`, `cliente_rua`,
    `cliente_numero`, `cliente_complemento`, `cliente_cep`, `cliente_bairro`, `desconto_de_cupom` of
    an item, `valor_decimal` of an extra field, and all eight fields of `endereco_entrega`.
  - Products: `unidade`, `observacoes`, `preco_minimo`, `multiplo`, `peso_bruto`, `largura`,
    `altura`, and `comprimento`.
  - Customers: `cnpj`. Price tables: `acrescimo` and `desconto`. Payment conditions:
    `valor_minimo`. Carriers: `estado`.
- **Changed in the types:** these fields had the wrong type. They now have the one that the sandbox
  returned on 2026-12-21, or the one in the examples of the pages where the sandbox had no data:
  - Products: `exibir_no_b2b` and `peso_dimensoes_unitario` are `0 | 1` when read, not a boolean. A
    comparison with `true` was never true. A write takes a boolean, 0, or 1.
  - Orders: `status_custom_id` and `percentual_total_comissao_pedido` are numbers, and
    `cliente_telefone` and `cliente_email` are lists of strings.
  - Customers: `bloqueado` is a boolean, and so is `excluido` of a contact. The `id` of a phone, an
    email, an extra address, and a contact is a number, not a string.
  - Categories: `categoria_pai_id` is a number. Carriers: `telefones` is a list of objects, in reads
    and in writes.
  - The `valor` of an extra field is `unknown`, in orders and in customers, because its type depends
    on the field. A write takes a number or a list now, and a read needs a check.
- Fixed in the types of the generic methods, where two reads of one resource declared different
  types: `status_faturamento` and `endereco_entrega` in the list of `/v2/pedidos`; `id`, `nome`, and
  `valor_minimo` in `/v1/condicoes_pagamento/{id}`; and `campo_extra_id` in `/v1/clientes/{id}`. In
  `/v1/pedidos` and `/v1/pagamentos`, three fields that the pages describe as `null` now say so.

## 0.5.0 - 2026-12-21

The Mercos documentation changed on 2026-12-17: integration codes, the tax reform taxes, multiple
warehouses, and 42 new operations. The integration codes and the tax fields were checked against
the sandbox on 2026-12-21. The warehouse fields and the new batch limit come from the documentation
alone, because the sandbox account has neither feature.

- New `getByIntegrationCode` and `updateByIntegrationCode` on `pedidos`, `clientes`, and
  `produtos`. They take the record's code in your own system (`codigo_pedido_integracao`,
  `codigo_cliente_integracao`, `codigo_produto_integracao`) where the other methods take the
  Mercos ID. An empty code, or one with a slash, is a `config` error before any request: Mercos
  saves a slash, but its route answers an HTML 404 for it.
- A path parameter of `.` or `..` is now a `config` error in every method, because the URL would
  resolve it to another route.
- `estoque.adjustMany` now takes up to 5,000 adjustments, the new Mercos limit. It refused more
  than 300 before.
- The types follow the new documentation, 211 operations in all. Orders, customers, and products
  gain their integration codes; order items gain `is`, `cbs`, `ibs`, `icms`, `base_icms`,
  `valor_icms`, and `estoque_id`; products gain `saldos_por_estoque` and
  `quantidade_itens_na_unidade`; `AjusteEstoque` gains `estoque_id`. The new routes, such as
  `/v1/estoques` and `/v1/configuracoes_ibs`, are typed in `request`, `list`, and `resource`.
- Two types lost something, because the documentation did. Records of
  `/v1/funil/{funil_id}/oportunidades` no longer declare `titulo`. The body of
  `PUT /v2/nota_fiscal/{id}` is now `unknown`: Mercos documents it as `multipart/form-data`, like
  the `POST`, and the SDK sends only JSON.
- The `route` of an `onAttempt` event shows an integration code as `{id}`, as it does with an ID.
  A read by code in production gets the same hint as a read by ID when it fails.

## 0.4.3 - 2026-09-20

- Fixed in the types: an item of `PedidoUpdate` now takes `id`. With it, Mercos changes that item.
  Without it, Mercos adds the item again, so the missing field led to doubled items.

## 0.4.2 - 2026-09-20

- Fixed: the list cursor now goes out as `2000-01-01 00:00:00`, with a space. The `T` form of the
  documentation made `/v1/divisoes` answer 422, and every route takes the space. A `T` in a
  `changedAfter` or `since` string becomes a space, and `mercosTimestamp` returns the space form.

## 0.4.1 - 2026-09-20

- When `pedidos.createAndRead` creates the order and then fails to read it, the error now has the
  order's ID in the new `createdId` field of `MercosError`. Before, a failed read lost the ID.
- `since` and `changedAfter` now also take a `Date`, converted to Brazilian time, which is the zone
  of `ultima_alteracao`. The new `mercosTimestamp` function does the same conversion.
- The `onAttempt` event has a new `error` field: `"network"` or `"timeout"` when no response came.
- `produtos.create` now returns `produtos_grade`, a list with the ID and the code of each child of
  a grid product. Those are the IDs that take a stock adjustment. The list is empty for a plain product.

## 0.4.0 - 2026-09-20

- New `onAttempt` option: a function called after every HTTP attempt, with the method, the route,
  the status, the duration, the attempt number, and the wait before the next attempt.
- New `minIntervalMs` option: the shortest time between the starts of two requests.
- New `listPages` on every resource and on the client: the same walk as `list`, one array per
  request.
- New `find` on every resource: one record by ID through the list, which works in production.
- New `pedidos.createAndRead`: creates the order and returns it as Mercos saved it, with the total.
- Fixed: the token mask no longer touches the data of a good response. It applies only to what
  feeds an error. Before, a field name or a value that contained the token text came back changed.
- The client and its resources are now frozen. An assignment over a resource fails where it's
  written. To wrap the client, build a new object around it.

## 0.3.1 - 2026-09-20

- Fixed: the `Pedido` type now has the customer fields that `pedidos.list` returns, such as
  `cliente_razao_social`. Before, it had only the fields of the read by ID.
- New filters: `representada_id` wherever `divisao_id` exists, for accounts with no divisions, and
  `excluido` on `produtos.list`.
- Fixed in the types of the generic methods: `/v2/pedidos` now takes `registros_por_pagina`, a list
  in `status_custom`, and a text or a number in `status` and `status_faturamento`.

## 0.3.0 - 2026-09-20

- New `request`, `list`, and `resource` methods on the client. They reach any route, typed by the
  documented schemas, through the same queue, retries, pagination, and errors as the named
  resources.
- `estoque.adjustMany` now refuses a batch of more than 300 adjustments before it sends anything.
  That's the Mercos limit for one request.
- Fixed in the types: the route that reads one user's rule for one customer named both of its
  path parameters `id`. They're now `usuario_id` and `cliente_id`.

## 0.2.0 - 2026-09-20

- New resources: `categorias`, `formasPagamento`, and `statusCustom`, each with `list`, `get`,
  `create`, and `update`.
- New `estoque` resource with `adjust` for one product and `adjustMany` for a batch.

## 0.1.2 - 2026-09-19

- The release workflow now stages the version on npm, and a maintainer approves it there. It
  doesn't publish directly anymore.
- Version 0.1.1 has a tag and no npm release, because npm refused the direct publish. Its changes
  ship in this version.

## 0.1.1 - 2026-09-19

- Fixed: when the API sends a validation error with an empty field name, as it does for an order
  with no payment condition, the entry in `fieldErrors` now has no `campo`. Before, `campo` was
  an empty string.
- Shorter README text and package description.

## 0.1.0 - 2026-09-19

First version.

- A `createMercos` client built on native `fetch`, with no runtime dependencies.
- A single request queue per client, and automatic retry on 429 responses, with a ceiling on
  the wait and on the retry count.
- A pagination iterator over `alterado_apos` that steps the cursor back so that records in
  the same second aren't lost, and that drops the repeats.
- A time limit on every attempt, 30 seconds by default, and up to two retries of a read after
  a network failure, a timeout, or a 502, 503, or 504. A write is never repeated.
- A `MercosError` class with a `kind` field, which normalizes the four shapes of `erros`.
- Resources: orders, customers, products, price tables, prices per table, payment conditions,
  carriers, users, and a token check.
- Types for the 169 documented operations, generated from `spec/mercos-openapi.json`. Grid
  products and grid orders share the route, and the input type, of the plain ones.
- A live test suite for the sandbox, `pnpm test:live`, that runs only when the tokens exist.
