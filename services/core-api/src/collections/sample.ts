import type { Json, Resolve } from "./openapi.js";

const MAX_DEPTH = 8;
// Schemas that refer to each other can branch without end.
const MAX_VALUES = 1000;

const FORMATS: Record<string, string> = {
  "date-time": "2026-01-01T00:00:00Z",
  date: "2026-01-01",
  email: "name@example.com",
  uuid: "00000000-0000-4000-8000-000000000000",
  uri: "https://example.com",
};

/** Makes example values for schemas. */
export function createSampler(resolve: Resolve) {
  /** A value that the schema itself names: an example, a default or a choice. */
  function given(raw: unknown): unknown {
    const schema = resolve(raw);
    const first = (list: unknown) => (Array.isArray(list) ? list[0] : undefined);
    return schema.example ?? first(schema.examples) ?? schema.default ?? schema.const ?? first(schema.enum);
  }

  function full(root: unknown): unknown {
    let left = MAX_VALUES;

    function make(raw: unknown, depth: number, parents: string[]): unknown {
      const ref = (raw as { $ref?: unknown } | null | undefined)?.$ref;
      if (left-- <= 0 || depth > MAX_DEPTH) return null;
      if (typeof ref === "string") {
        if (parents.includes(ref)) return null;
        parents = [...parents, ref];
      }
      const known = given(raw);
      if (known !== undefined) return known;

      const schema = resolve(raw);
      const [choice] = [schema.oneOf, schema.anyOf].find(Array.isArray) ?? [];
      if (Array.isArray(schema.allOf)) {
        const parts = [...schema.allOf, { ...schema, allOf: undefined }].map((part) => make(part, depth + 1, parents));
        const objects = parts.filter((p) => typeof p === "object" && p !== null && !Array.isArray(p));
        return objects.length ? Object.assign({}, ...objects) : (parts.find((p) => p !== null) ?? null);
      }
      if (choice && !schema.properties) return make(choice, depth + 1, parents);

      const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== "null") : schema.type;
      if (type === "object" || schema.properties) {
        const properties = Object.entries((schema.properties ?? {}) as Json).filter(([, p]) => resolve(p).readOnly !== true);
        return Object.fromEntries(properties.map(([key, p]) => [key, make(p, depth + 1, parents)]));
      }
      if (type === "array" || schema.items) return [make(schema.items, depth + 1, parents)];
      if (type === "integer" || type === "number") return schema.minimum ?? 0;
      if (type === "boolean") return true;
      if (type === "string") return FORMATS[String(schema.format)] ?? "string";
      return null;
    }

    return make(root, 0, []) ?? {};
  }

  return { given, full };
}
