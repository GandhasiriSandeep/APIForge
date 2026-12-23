import { ApiError } from "../errors.js";
import type { RequestContent } from "./content.js";

export type ImportedFolder = { name: string; folders: ImportedFolder[]; requests: { name: string; content: RequestContent }[] };
export type ImportedCollection = Omit<ImportedFolder, "name"> & {
  name: string;
  description: string | null;
  variables: { key: string; value: string; isSecret: boolean }[];
  /** What could not be brought over, and which requests it concerns. */
  warnings: { message: string; requests: string[] }[];
};

export const MAX_ITEMS = 5000;
export const tooLarge = () => new ApiError(400, "too_large", `A collection can have up to ${MAX_ITEMS} requests and folders`);

export const nameOf = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 255) : "Untitled");

/** Collects warnings, with the requests that share one listed together. */
export function createWarnings() {
  const found = new Map<string, string[]>();
  return {
    warn(message: string, requestName?: string) {
      const names = found.get(message) ?? [];
      if (requestName && !names.includes(requestName)) names.push(requestName);
      found.set(message, names);
    },
    warnings: () => [...found].map(([message, requests]) => ({ message, requests })),
  };
}
export type Warn = ReturnType<typeof createWarnings>["warn"];
