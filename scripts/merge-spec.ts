// Merges the OpenAPI fragments from the cached pages into a single committed document.
// Each page carries the document for one operation only, with messy path keys. This script
// normalizes them, drops the drafts, and applies the manual fixes from spec/patches.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { BASE_URLS } from "../src/client.ts";
import { extractOpenApi, readIndex, SPEC_FILE } from "./lib/docs.ts";

type Json = Record<string, unknown>;

interface Patches {
  /** By page slug: the real path of an operation published under a draft key. */
  paths: Record<string, string>;
  /** By page slug: the variant name when two operations share a path and a method. */
  variants: Record<string, string>;
  /** Read-by-ID paths whose page declares, and exemplifies, an array, while the API returns one record. */
  records: { paths: string[]; reason: string };
  /** Paths whose page declares an object, with no useful example, while the API returns a list. */
  lists: { paths: string[]; reason: string };
  /** Fields whose declared type is wrong, with the right schema. A dot goes into an object or a list. */
  types: { in: ("reads" | "writes")[]; resource: string; fields: Record<string, Json>; reason: string }[];
  /** Fields that every read of the resource returns, and that at least one of its pages doesn't declare. */
  missing: { resource: string; fields: Record<string, Json>; reason: string }[];
  /** Resources whose reads all return the same record, while each page declares a part of it. */
  sameRecord: { resources: string[]; reason: string };
  /** By resource: fields that come back as null, though no page says so. */
  nulls: { fields: Record<string, string[]>; reason: string };
  /** Targeted fixes to the final document, by JSON Pointer. One fact, one entry. A null removes the key. */
  set: { pointers: string[]; value: unknown; reason: string }[];
}

const METHODS = new Set(["get", "post", "put", "delete", "patch"]);
const TOKEN_HEADERS = new Set(["applicationtoken", "companytoken"]);

const patches = JSON.parse(readFileSync("spec/patches.json", "utf8")) as Patches;

/** "/v1/eventos/-1-1" and "/v1/clientes?alterado_apos= " become "/v1/eventos" and "/v1/clientes". */
function normalizePath(key: string): string {
  return key
    .replace(/\?.*$/, "")
    .trim()
    .replace(/(-\d+)+$/, "")
    .replace(/\/+$/, "");
}

function operationId(method: string, path: string): string {
  return `${method}_${path}`
    .replace(/[{}]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function setPointer(doc: Json, pointer: string, value: unknown): void {
  const keys = pointer
    .split("/")
    .slice(1)
    .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"));
  let node = doc;
  for (const key of keys.slice(0, -1)) {
    if (typeof node[key] !== "object" || node[key] === null)
      throw new Error(`Invalid pointer in patches.json: ${pointer}`);
    node = node[key] as Record<string, unknown>;
  }
  if (value === null) delete node[keys.at(-1)!];
  else node[keys.at(-1)!] = value;
}

type Media = { schema?: Json; example?: unknown; examples?: Record<string, Json> };

/** Two pages publish a field name with a space or a tab at the end, which the API doesn't use. */
function trimNames(node: unknown): void {
  if (typeof node !== "object" || node === null) return;
  const schema = node as { properties?: Record<string, Json> };
  if (schema.properties)
    schema.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([name, field]) => [name.trim(), field]),
    );
  for (const child of Object.values(node)) trimNames(child);
}

/** The JSON part of a request body or of a response. */
function jsonMedia(body: unknown): Media | undefined {
  return (body as { content?: Record<string, Media> } | undefined)?.content?.["application/json"];
}

/** Fields that every record carries. The pages declare them and almost never mark them as required. */
const ALWAYS_PRESENT = ["id", "ultima_alteracao"];

/**
 * Whether an example is a list or a single record. Some pages publish the example as a JSON string,
 * not always valid JSON, so for strings the first character decides.
 */
function container(example: unknown): "list" | "record" | undefined {
  const opening = typeof example === "string" ? example.trimStart()[0] : undefined;
  if (Array.isArray(example) || opening === "[") return "list";
  if ((typeof example === "object" && example !== null) || opening === "{") return "record";
  return undefined;
}

/**
 * Fixes the shape of a GET 200 schema. The pages often declare `object` for a list, or `array` for
 * a single record, while the example on the same page shows the real container. The example wins.
 */
function fixRecordSchema(path: string, operation: Json): void {
  const content = jsonMedia((operation.responses as Json | undefined)?.["200"]);
  const schema = content?.schema;
  if (!content || !schema) return;

  const examples = [content.example, ...Object.values(content.examples ?? {}).map((e) => e.value)].map(container);
  const lists = examples.includes("list");
  const records = examples.includes("record");
  const record = (schema.type === "array" ? schema.items : schema) as Json | undefined;
  if (schema.type === "object" && ((lists && !records) || patches.lists.paths.includes(path)))
    content.schema = { type: "array", items: schema };
  else if (schema.type === "array" && record && ((records && !lists) || patches.records.paths.includes(path)))
    content.schema = record;
}

/** Marks the fields that every record carries as required in what a GET returns. */
function requireAlwaysPresent(get: Json | undefined): void {
  const schema = jsonMedia((get?.responses as Json | undefined)?.["200"])?.schema;
  const record = (schema?.items ?? schema) as Json | undefined;
  const declared = propertiesOf(record) ?? {};
  const required = new Set([
    ...((record?.required as string[] | undefined) ?? []),
    ...ALWAYS_PRESENT.filter((key) => key in declared),
  ]);
  if (record && required.size > 0) record.required = [...required];
}

const SAYS_NULL = new RegExp(
  [
    /\b(?:retorna|retornado como|envie|informe|pode ser) `?null\b/, // "retornado como `null`"
    /(?:[,.]|campo) será(?: sempre)? `?null\b/, // but not "o Tamanho será `null`", which is about another field
    /`null`? = /, // "`null = Não utiliza B2B`"
    /\bnull`?(?: ou vazio)? remove\b/,
  ]
    .map((wording) => wording.source)
    .join("|"),
  "i",
);

/**
 * Marks a field as nullable when its own description says that Mercos returns or takes null, and the
 * schema doesn't. A field with no type accepts anything already, and OpenAPI allows no `nullable` there.
 */
function declareNulls(node: unknown): void {
  if (typeof node !== "object" || node === null) return;
  for (const field of Object.values(((node as Json).properties ?? {}) as Record<string, Json>))
    if (field.type && SAYS_NULL.test(String(field.description))) field.nullable = true;
  for (const child of Object.values(node)) declareNulls(child);
}

/** The routes of one resource: the collection, one record by ID, and one record by integration code. */
const ROUTES = ["", "/{id}", "/integracao/{id}"];

type Properties = Record<string, Json>;

function propertiesOf(schema: Json | undefined): Properties | undefined {
  return ((schema?.items ?? schema) as Json | undefined)?.properties as Properties | undefined;
}

/** The schema that a chain of names leads to, through objects and lists. With no name, the schema itself. */
function schemaAt(schema: Json | undefined, names: string[]): Json | undefined {
  return names.reduce((parent: Json | undefined, name) => propertiesOf(parent)?.[name], schema);
}

/**
 * The schemas of a field, one per route of the resource that has it. "reads" is the record as Mercos
 * returns it, after a create or an update too, and "writes" is the body that goes out.
 */
function fieldsOf(kind: "reads" | "writes", resource: string, name: string): Json[] {
  const routes = ROUTES.map((route) => resource + route);
  const fields: Json[] = [];
  for (const [path, item] of Object.entries(paths)) {
    // A variant is a path with a `#` until it folds.
    if (!routes.includes(path.split("#")[0]!)) continue;
    const { get, post, put } = item as Record<string, { responses?: Properties; requestBody?: Json } | undefined>;
    const returned = [get?.responses?.["200"], post?.responses?.["201"], put?.responses?.["200"]];
    for (const body of kind === "reads" ? returned : [post?.requestBody, put?.requestBody]) {
      const field = schemaAt(jsonMedia(body)?.schema, name.split("."));
      if (field) fields.push(field);
    }
  }
  if (fields.length === 0)
    throw new Error(`patches.json lists a field that is in none of the ${kind} of ${resource}: ${name}`);
  return fields;
}

/** What the GETs of a resource return, one schema per route. A create or an update may return less. */
function getsOf(resource: string): Json[] {
  return ROUTES.flatMap((route) => {
    const get = paths[resource + route]?.get as { responses?: Properties } | undefined;
    const schema = jsonMedia(get?.responses?.["200"])?.schema;
    return schema ? [schema] : [];
  });
}

/** Declares a field in the GETs of the resource that leave it out. */
function addMissing(resource: string, name: string, schema: Json): void {
  const parents = name.split(".");
  const key = parents.pop()!;
  let added = false;
  for (const get of getsOf(resource)) {
    const properties = propertiesOf(schemaAt(get, parents));
    if (!properties || properties[key]) continue;
    properties[key] = structuredClone(schema);
    added = true;
  }
  if (!added) throw new Error(`patches.json adds a field that no GET of ${resource} leaves out: ${name}`);
}

/** Copies into a record the fields that only the other one declares, at any depth. */
function fillFrom(record: Json, other: Json): void {
  const properties = propertiesOf(record);
  if (!properties) return;
  for (const [name, field] of Object.entries(propertiesOf(other) ?? {}))
    if (properties[name]) fillFrom(properties[name], field);
    else properties[name] = structuredClone(field);
}

/** Replaces the whole schema of a field except its description. */
function retype(field: Json, schema: Json = {}): void {
  for (const key of Object.keys(field)) if (key !== "description") delete field[key];
  Object.assign(field, structuredClone(schema));
}

/**
 * The value of an extra field is a text, a number, a list, or a file, depending on the field. The
 * pages say so and still declare one type, a different one on each route. With none, it's `unknown`.
 */
function openExtraValues(node: unknown): void {
  if (typeof node !== "object" || node === null) return;
  const value = propertiesOf((node as { properties?: Properties }).properties?.extras)?.valor;
  if (value) retype(value);
  for (const child of Object.values(node)) openExtraValues(child);
}

/** Example name for the operation that owns the path, next to the variants folded into it. */
const BASE_EXAMPLE = "default";

function namedExamples(media: Media, name: string): Record<string, Json> {
  if (media.examples)
    return Object.fromEntries(Object.entries(media.examples).map(([key, value]) => [`${name}: ${key}`, value]));
  return media.example === undefined ? {} : { [name]: { value: media.example } };
}

/**
 * Two pages can document the same path and method with different bodies: a plain order and an order
 * with grid products, for instance. OpenAPI allows one operation per path and method, so the bodies
 * become a `oneOf` inside the operation that owns the path, and each one keeps its example.
 */
function foldVariant(base: Json, variant: Json, name: string): void {
  const into = jsonMedia(base.requestBody);
  const from = jsonMedia(variant.requestBody);
  if (into && from?.schema) {
    const link = (variant.externalDocs as { url: string }).url;
    const body = { title: name, description: `${String(variant.summary)}. ${link}`, ...from.schema };
    const folded = into.schema?.oneOf as Json[] | undefined;
    into.examples = { ...(folded ? into.examples : namedExamples(into, BASE_EXAMPLE)), ...namedExamples(from, name) };
    into.schema = { oneOf: [...(folded ?? [{ title: BASE_EXAMPLE, ...into.schema }]), body] };
    delete into.example;
  } else if (from) {
    base.requestBody ??= variant.requestBody;
  }
  base.responses = { ...(variant.responses as Json), ...(base.responses as Json) };
}

const paths: Record<string, Json> = {};
const notes: string[] = [];
let operations = 0;

for (const page of readIndex()) {
  if (!existsSync(page.file)) throw new Error(`Page missing from the cache: ${page.file}. Run "pnpm spec:fetch".`);
  const fragment = extractOpenApi(readFileSync(page.file, "utf8"));
  if (!fragment) continue;
  trimNames(fragment);

  for (const [rawPath, item] of Object.entries(fragment.paths as Record<string, Json>)) {
    for (const [method, rawOperation] of Object.entries(item)) {
      if (!METHODS.has(method)) continue;
      const path = patches.paths[page.slug] ?? normalizePath(rawPath);
      if (!/^\/v\d+\//.test(path)) {
        notes.push(`dropped (draft with no fix): ${method.toUpperCase()} ${rawPath} [${page.slug}]`);
        continue;
      }

      let key = path;
      if (paths[key]?.[method]) {
        key = `${path}#${patches.variants[page.slug] ?? page.slug}`;
        if (!patches.variants[page.slug]) notes.push(`variant with no name in patches.json: ${key}`);
        if (paths[key]?.[method]) throw new Error(`Unresolved collision: ${method.toUpperCase()} ${key}`);
      }

      const operation = rawOperation as Json;
      if (method === "get") fixRecordSchema(path, operation);
      const parameters = ((operation.parameters as Json[] | undefined) ?? []).filter(
        (parameter) => !(parameter.in === "header" && TOKEN_HEADERS.has(String(parameter.name).toLowerCase())),
      );
      paths[key] ??= {};
      paths[key][method] = {
        ...operation,
        operationId: operationId(method, key),
        summary: operation.summary ?? page.title,
        externalDocs: { url: page.url.replace(/\.md$/, "") },
        parameters: parameters.length > 0 ? parameters : undefined,
      };
      operations++;
    }
  }
}

// The pointers in patches.json name the variant keys, so the fixes go in before the variants fold.
for (const patch of patches.set) for (const pointer of patch.pointers) setPointer({ paths }, pointer, patch.value);

// A route that has the right type already keeps its example and its default. Two lists can still
// differ in their items, so a list is always replaced.
for (const { in: kinds, resource, fields } of patches.types)
  for (const kind of kinds)
    for (const [name, schema] of Object.entries(fields))
      for (const field of fieldsOf(kind, resource, name))
        if (field.type !== schema.type || schema.items) retype(field, schema);
for (const { resource, fields } of patches.missing)
  for (const [name, schema] of Object.entries(fields)) addMissing(resource, name, schema);
for (const resource of patches.sameRecord.resources)
  for (const record of getsOf(resource)) for (const other of getsOf(resource)) fillFrom(record, other);
for (const [resource, names] of Object.entries(patches.nulls.fields))
  for (const name of names)
    for (const field of fieldsOf("reads", resource, name)) if (field.type) field.nullable = true;
// After the patches, because they add some of these fields.
for (const item of Object.values(paths)) requireAlwaysPresent(item.get as Json | undefined);
openExtraValues(paths);
declareNulls(paths);

// The divisions page says that accounts with no divisions send `representada_id` wherever the others
// send `divisao_id`. The route pages document only the second one. This runs after the patches,
// because some of them append to a parameter list by index.
for (const item of Object.values(paths)) {
  const parameters = (item.get as Json | undefined)?.parameters as Json[] | undefined;
  const divisao = parameters?.find((parameter) => parameter.name === "divisao_id" && parameter.in === "query");
  if (parameters && divisao && !parameters.some((parameter) => parameter.name === "representada_id")) {
    parameters.push({
      ...divisao,
      name: "representada_id",
      description: "Para contas sem divisões, no lugar de `divisao_id`.",
    });
  }
}

for (const key of Object.keys(paths).filter((path) => path.includes("#"))) {
  const [path, name] = key.split("#") as [string, string];
  for (const [method, variant] of Object.entries(paths[key]!))
    foldVariant(paths[path]![method] as Json, variant as Json, name);
  delete paths[key];
}

const document: Json = {
  openapi: "3.0.3",
  info: {
    title: "Mercos integration API",
    version: "1.0.0",
    description:
      "Unofficial document, assembled from the fragments published at docs.mercos.com. " +
      "Generated by scripts/merge-spec.ts. Do not edit by hand; use spec/patches.json.",
  },
  servers: [
    { url: BASE_URLS.sandbox, description: "Sandbox" },
    { url: BASE_URLS.production, description: "Production" },
  ],
  security: [{ ApplicationToken: [], CompanyToken: [] }],
  paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b))),
  components: {
    securitySchemes: {
      ApplicationToken: { type: "apiKey", in: "header", name: "ApplicationToken" },
      CompanyToken: { type: "apiKey", in: "header", name: "CompanyToken" },
    },
  },
};

writeFileSync(SPEC_FILE, `${JSON.stringify(document, null, 2)}\n`);
for (const note of notes) console.warn(`warning: ${note}`);
console.log(`${operations} operations across ${Object.keys(paths).length} paths written to ${SPEC_FILE}.`);
