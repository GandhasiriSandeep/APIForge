import { parse as parseYaml } from "yaml";
import { ApiError } from "../errors.js";
import type { ImportedCollection } from "./imported.js";
import { isOpenApi, parseOpenApi } from "./openapi.js";
import { parsePostman } from "./postman.js";

/** Reads a Postman collection or an OpenAPI (Swagger) file, whichever it turns out to be. */
export function parseImport(text: string): { source: "Postman" | "OpenAPI"; collection: ImportedCollection } {
  const content = parseText(text.replace(/^\uFEFF/, ""));
  if (isOpenApi(content)) return { source: "OpenAPI", collection: parseOpenApi(content) };
  const looksLikePostman = typeof content === "object" && content !== null && ("info" in content || "_postman_variable_scope" in content);
  if (looksLikePostman) return { source: "Postman", collection: parsePostman(content) };
  throw unknownFile();
}

function parseText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    try {
      return parseYaml(text, { logLevel: "silent" });
    } catch {
      throw unknownFile();
    }
  }
}

const unknownFile = () => new ApiError(400, "invalid_file", "This is not a Postman collection or an OpenAPI (Swagger) file.");
