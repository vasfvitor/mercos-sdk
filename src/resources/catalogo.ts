// Resources with no behavior of their own: only a path, types, and filters. The logic lives in base.ts.
import type {
  Categoria,
  CategoriaInput,
  CategoriaUpdate,
  Cliente,
  ClienteInput,
  ClienteUpdate,
  CondicaoPagamento,
  FormaPagamento,
  FormaPagamentoInput,
  FormaPagamentoUpdate,
  ProdutoTabelaPreco,
  StatusCustom,
  StatusCustomInput,
  StatusCustomUpdate,
  TabelaPreco,
  Transportadora,
  Usuario,
} from "../types.ts";
import type { CrudResource, DivisaoFilters, IntegrationCodeAccess, ReadOnlyResource } from "./base.ts";

export type ClienteFilters = {
  /** `true` lists only the deleted customers, and `false` only the others. Without it, both come. */
  excluido?: boolean;
};

export type ClientesResource = CrudResource<Cliente, ClienteInput, ClienteUpdate, ClienteFilters> &
  IntegrationCodeAccess<Cliente, ClienteUpdate>;
export type TabelasPrecoResource = ReadOnlyResource<TabelaPreco, DivisaoFilters>;
export type ProdutosTabelaPrecoResource = ReadOnlyResource<ProdutoTabelaPreco, DivisaoFilters>;
export type CondicoesPagamentoResource = ReadOnlyResource<CondicaoPagamento, DivisaoFilters>;
export type TransportadorasResource = ReadOnlyResource<Transportadora>;
export type UsuariosResource = ReadOnlyResource<Usuario>;
export type CategoriasResource = CrudResource<Categoria, CategoriaInput, CategoriaUpdate, DivisaoFilters>;
export type FormasPagamentoResource = CrudResource<FormaPagamento, FormaPagamentoInput, FormaPagamentoUpdate>;
export type StatusCustomResource = CrudResource<StatusCustom, StatusCustomInput, StatusCustomUpdate>;
