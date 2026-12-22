import assert from "node:assert/strict";
import { test } from "node:test";
import { collect, type InputOf, type ItemOf, type PedidoItemInput, type UpdateOf } from "../src/index.ts";
import { fake, LIMITED, rejectsWith, THROTTLED, trackConcurrency } from "./helpers.ts";

const TITULO = { cliente_id: 7, data_vencimento: "2026-01-31", numero_documento: "A-1", valor: 10.5 };

test("request fills and encodes path parameters, and sends the query and the body", async () => {
  const { mercos, calls } = fake([{ body: [] }, { body: {} }]);

  await mercos.request("GET", "/v1/funil/{funil_id}/etapas", {
    params: { funil_id: "a/b" },
    query: { alterado_apos: "2024-01-01T00:00:00" },
  });
  await mercos.request("PUT", "/v1/titulos/{id}", { params: { id: 42 }, body: TITULO });

  assert.equal(calls[0]?.url.pathname, "/api/v1/funil/a%2Fb/etapas");
  assert.equal(calls[0]?.url.searchParams.get("alterado_apos"), "2024-01-01T00:00:00");
  assert.equal(calls[1]?.method, "PUT");
  assert.equal(calls[1]?.url.pathname, "/api/v1/titulos/42");
  assert.deepEqual(calls[1]?.body, TITULO);
});

test("a missing path parameter fails before any request", async () => {
  const { mercos, calls } = fake([]);
  const path: string = "/v1/titulos/{id}";
  await assert.rejects(mercos.request("GET", path), rejectsWith("config"));
  await assert.rejects(collect(mercos.list(path)), rejectsWith("config"));
  assert.equal(calls.length, 0);
});

test("list walks the pages of a path with no named resource, and drops the repeat", async () => {
  const titulo = (id: number, ultima_alteracao: string) => ({ ...TITULO, id, ultima_alteracao });
  const { mercos, calls } = fake([
    { body: [titulo(1, "2024-01-01 10:00:00"), titulo(2, "2024-01-02 10:00:00")], headers: LIMITED },
    { body: [titulo(2, "2024-01-02 10:00:00"), titulo(3, "2024-01-03 10:00:00")] },
  ]);

  const titulos = await collect(mercos.list("/v1/titulos", { changedAfter: "2023-12-31T00:00:00" }));

  assert.deepEqual(
    titulos.map((each) => each.id),
    [1, 2, 3],
  );
  assert.equal(calls[0]?.url.pathname, "/api/v1/titulos");
  // The "T" of the documentation goes out as the space that every route takes.
  assert.equal(calls[0]?.url.searchParams.get("alterado_apos"), "2023-12-31 00:00:00");
});

test("resource gives the four methods, and create reads the ID from the header", async () => {
  const { mercos, calls } = fake([
    { status: 201, headers: { MeusPedidosID: "77" } },
    { body: {} },
    { body: { ...TITULO, id: 77 } },
  ]);
  const titulos = mercos.resource("/v1/titulos");

  assert.equal((await titulos.create(TITULO)).id, 77);
  await titulos.update(77, TITULO);
  await titulos.get(77);

  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url.pathname}`),
    ["POST /api/v1/titulos", "PUT /api/v1/titulos/77", "GET /api/v1/titulos/77"],
  );
});

test("create on a route that answers with no ID returns the body and no ID", async () => {
  const { mercos } = fake([{ body: [{ id: 1 }, { id: 2 }] }]);
  const created = await mercos.resource("/v1/atendimentos").create([]);
  assert.equal(created.id, undefined);
  assert.deepEqual(created.data, [{ id: 1 }, { id: 2 }]);
});

test("two parameters in one path take two values", async () => {
  const { mercos, calls } = fake([{ body: {} }]);
  await mercos.request("GET", "/v1/usuarios_clientes/usuario/{usuario_id}/cliente/{cliente_id}", {
    params: { usuario_id: 10, cliente_id: 99 },
  });
  assert.equal(calls[0]?.url.pathname, "/api/v1/usuarios_clientes/usuario/10/cliente/99");
});

test("a path parameter that the URL would resolve away is refused before any request", async () => {
  const { mercos, calls } = fake([]);
  const params = { id: ".." };
  await assert.rejects(mercos.request("GET", "/v2/pedidos/integracao/{id}", { params }), rejectsWith("config"));
  assert.equal(calls.length, 0);
});

test("a form goes out as it is, with no Content-Type of ours, and again after a 429", async () => {
  const { mercos, calls } = fake([THROTTLED, { status: 201, body: { id: 9 } }]);
  const body = new FormData();

  const { data } = await mercos.request("POST", "/v2/nota_fiscal", { body });

  assert.equal(data.id, 9);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.body, body);
    assert.equal("Content-Type" in call.headers, false);
  }
});

test("a form from another FormData class isn't sent as JSON", async () => {
  const { mercos, calls } = fake([{ body: {} }]);
  const body = { [Symbol.toStringTag]: "FormData" } as unknown as FormData;
  await mercos.request("POST", "/v2/nota_fiscal", { body });
  assert.equal(calls[0]!.body, body);
  assert.equal("Content-Type" in calls[0]!.headers, false);
});

test("a lowercase method on a loose path still reads like a GET: it retries a gateway error", async () => {
  const { mercos, calls } = fake([{ status: 502, body: "" }, { body: { id: 55 } }]);
  const path: string = "/v1/clientes/55";
  const { data } = await mercos.request("get", path);
  assert.deepEqual(data, { id: 55 });
  assert.deepEqual(
    calls.map((call) => call.method),
    ["GET", "GET"],
  );
});

test("generic and named calls share one queue", async () => {
  const { slow, peak } = trackConcurrency({ body: [] });
  const { mercos } = fake([slow, slow, slow]);
  await Promise.all([
    mercos.request("GET", "/v1/segmentos"),
    collect(mercos.clientes.list()),
    collect(mercos.list("/v1/redes")),
  ]);
  assert.equal(peak(), 1);
});

test("a path typed as a plain string skips the schema", async () => {
  const { mercos, calls } = fake([{ body: { anything: true } }]);
  const path: string = "/v9/not_documented/{id}";
  const { data } = await mercos.request("PATCH", path, { params: { id: 1 }, body: { free: "form" } });
  assert.deepEqual(data, { anything: true });
  assert.equal(calls[0]?.url.pathname, "/api/v9/not_documented/1");
});

/** A compile-time check that the value is a `T`. */
function is<T>(_value: T): void {}

// Compile-time checks: `pnpm check` fails when one of these stops holding. Nothing here runs.
export async function typeChecks() {
  const { mercos } = fake([]);

  const [item] = await collect(mercos.list("/v1/titulos"));
  const listed: ItemOf<"/v1/titulos"> | undefined = item;
  const valor: number | undefined = listed?.valor;
  // The by-ID sibling of this path names its parameter `{tag_id}`, and the update type still resolves.
  const tag: UpdateOf<"/v1/tags_de_clientes"> = { nome: "VIP" };
  const { data } = await mercos.request("GET", "/v1/titulos/{id}", { params: { id: 1 } });
  const vencimento: string | undefined = data.data_vencimento;

  // The spec patches: the prose of the pages documents these filters, and the schemas left them out.
  mercos.list("/v2/pedidos", { filters: { status_custom: [0, 4], registros_por_pagina: 15, status: "2" } });
  mercos.list("/v1/produtos", { filters: { excluido: false, representada_id: 1 } });
  mercos.produtos.list({ filters: { excluido: false, representada_id: 1 } });
  for await (const pedido of mercos.pedidos.list({ filters: { representada_id: 1 } })) {
    // The list page has the customer fields, and the read-by-ID page has the items.
    const merged: [string | undefined, number] = [pedido.cliente_razao_social, pedido.itens?.length ?? 0];
    return merged;
  }

  // The routes by integration code get the same patches as the ones by ID: a product comes back as
  // one record, an order item takes its `id` and a number in `preco_tabela`, and null clears a code.
  const params = { id: "A-1" };
  const produto = await mercos.request("GET", "/v1/produtos/integracao/{id}", { params });
  const nome: string | undefined = produto.data.nome;
  const itens = [{ id: 3, produto_id: 7, quantidade: 1, preco_tabela: 48.6, ibs: null }];
  await mercos.request("PUT", "/v2/pedidos/integracao/{id}", { params, body: { itens } });
  await mercos.pedidos.updateByIntegrationCode("A-1", { codigo_pedido_integracao: null });
  // The product page says to send null for a product with no IPI, no ST, or no commission.
  await mercos.produtos.create({ nome: "Caixa", preco_tabela: 10, ipi: null, st: null, comissao: null });
  const pedido = await mercos.pedidos.get(1);
  // @ts-expect-error: the date of an order can be null.
  is<string | undefined>(pedido.data_emissao);
  // The sandbox returned null in the next three, and the pages don't say so.
  // @ts-expect-error: a field that only the list schema has.
  is<string | undefined>(pedido.cliente_cnpj);
  // @ts-expect-error: a field inside an object.
  is<string | undefined>(pedido.endereco_entrega?.cep);
  const { unidade, exibir_no_b2b, peso_dimensoes_unitario, produtos_grade } = await mercos.produtos.get(1);
  // @ts-expect-error: a product with no unit.
  is<string | undefined>(unidade);
  // The sandbox returned these with another type than the pages declare.
  is<0 | 1 | undefined>(exibir_no_b2b);
  is<0 | 1 | undefined>(peso_dimensoes_unitario);
  is<number | null | undefined>(pedido.status_custom_id);
  is<number | undefined>(pedido.percentual_total_comissao_pedido);
  is<string[] | undefined>(pedido.cliente_telefone);
  is<string[] | undefined>(pedido.cliente_email);
  const cliente = await mercos.clientes.get(1);
  is<boolean | undefined>(cliente.bloqueado);
  is<number | undefined>(cliente.telefones?.[0]?.id);
  is<number | undefined>((await mercos.categorias.get(1)).categoria_pai_id);
  const { telefones } = await mercos.transportadoras.get(1);
  is<string | undefined>(telefones?.[0]?.numero);
  // The pages leave these out, or declare an object where a list comes back.
  is<string | undefined>(pedido.itens?.[0]?.produto_nome);
  is<number | undefined>((await mercos.condicoesPagamento.get(1)).representada_id);
  is<number | undefined>((await collect(mercos.list("/v1/nota_fiscal")))[0]?.empresa_id);
  is<number[] | undefined>(produtos_grade?.[0]?.itens_variacoes_ids);
  is<number | null | undefined>(cliente.extras?.[0]?.valor_decimal);
  // These two return a list, and the pages say a record.
  is<number | undefined>((await mercos.request("GET", "/v1/variacoes/{id}", { params: { id: 1 } })).data[0]?.id);
  const historico = await mercos.request("GET", "/v1/pedidos/{id}/status", { params: { id: 1 } });
  is<number | undefined>(historico.data[0]?.status_id);
  // The example of the page has null here, on the list and not on the read by ID.
  // @ts-expect-error: a receivable with no document number.
  is<string | undefined>(data.numero_documento);
  // The account names its variations, so any name goes, and none is certain to be there.
  for (const variacao of produtos_grade?.[0]?.itens_variacoes_nomes ?? []) {
    is<string | undefined>(variacao.Material);
    // @ts-expect-error: a variation that this account may not have.
    is<string>(variacao.cor);
  }
  // Only the page of the read by ID declares these two, and the list returns them in every order.
  const [listado] = await collect(mercos.list("/v2/pedidos"));
  if (listado) is<[string, number | undefined]>([listado.ultima_alteracao, listado.itens?.length]);
  // The examples of the pages, which their own schemas refused.
  const itens_variacao = [
    { nome: "Verde", ordem: 1 },
    { id: 357, excluido: true },
  ];
  is<UpdateOf<"/v1/variacoes">>({ nome: "Cor", itens_variacao });
  is<PedidoItemInput>({ produto_id: 7, quantidade: 1, preco_tabela: 10, preco_liquido: 9 });
  const motivos = [{ nome: "Novo Motivo" }, { id: 101, excluido: true }];
  await mercos.request("POST", "/v1/funil/{funil_id}/motivos_de_perda", { params: { funil_id: 3 }, body: motivos });
  is<InputOf<"/v1/produtos_tabela_preco_em_lote">>([{ tabela_id: 64, preco: 21, produto_id: 1332 }]);
  // What was read goes back in a write, the nulls included.
  await mercos.produtos.update(1, { nome: "Caixa", preco_tabela: 10, unidade, saldo_estoque: null });
  const { rua, numero, nome_fantasia } = cliente;
  await mercos.clientes.update(1, { razao_social: "Ana", tipo: "F", rua, numero, nome_fantasia });
  const { transportadora_id, valor_frete } = pedido;
  await mercos.pedidos.update(1, { transportadora_id, valor_frete });
  // @ts-expect-error: Mercos refuses null in the notes of an order, although it can return one.
  await mercos.pedidos.update(1, { observacoes: null });
  await mercos.produtos.update(1, { nome: "Caixa", preco_tabela: 10, exibir_no_b2b, peso_dimensoes_unitario });
  await mercos.request("PUT", "/v1/transportadoras/{id}", { params: { id: 1 }, body: { nome: "Rápida", telefones } });
  // The value of an extra field depends on the field, so a write takes any and a read has to check.
  await mercos.pedidos.update(1, { extras: [{ id: 1, valor: 15 }] });
  // @ts-expect-error: it isn't always a number.
  is<number | undefined>(pedido.extras?.[0]?.valor);
  // @ts-expect-error: Mercos returns null for a record with no code.
  const codigo: string | undefined = produto.data.codigo_produto_integracao;

  // @ts-expect-error: the update type resolved to the schema, not to `unknown`.
  const notATag: UpdateOf<"/v1/tags_de_clientes"> = 5;
  // @ts-expect-error: the path has a parameter, so `params` is required.
  await mercos.request("GET", "/v1/titulos/{id}");
  // @ts-expect-error: `valor` is a number.
  await mercos.request("POST", "/v1/titulos", { body: { ...TITULO, valor: "10" } });
  // @ts-expect-error: the specification documents no DELETE for this path.
  await mercos.request("DELETE", "/v1/titulos");
  // @ts-expect-error: an invoice goes as a form, and an object would go as JSON.
  await mercos.request("PUT", "/v2/nota_fiscal/{id}", { params: { id: 1 }, body: { nota_fiscal: "{}" } });
  // @ts-expect-error: `resource` takes only paths with no parameters.
  mercos.resource("/v1/funil/{funil_id}/etapas");
  // @ts-expect-error: `cliente_id` is required.
  await mercos.resource("/v1/titulos").create({ valor: 1 });

  return [valor, tag, vencimento, nome, codigo, notATag];
}
