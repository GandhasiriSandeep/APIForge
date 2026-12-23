/**
 * Indents JSON without rewriting its values: `JSON.stringify(JSON.parse(x))`
 * would round large ids, drop repeated keys and change `1.10` to `1.1`.
 * Returns null if the text is not JSON.
 */
export function formatJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  const out: string[] = [];
  let depth = 0;
  const newline = () => out.push("\n", "  ".repeat(depth));

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "{" || token === "[") {
      out.push(token);
      const next = tokens[i + 1]!;
      if (next === "}" || next === "]") {
        out.push(next);
        i++;
      } else {
        depth++;
        newline();
      }
    } else if (token === "}" || token === "]") {
      depth--;
      newline();
      out.push(token);
    } else if (token === ",") {
      out.push(token);
      newline();
    } else {
      out.push(token === ":" ? ": " : token);
    }
  }
  return out.join("");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** A status in words and the class of its colour. In gRPC, 0 is success and anything else an error. */
export function describeStatus(isGrpc: boolean, status: number) {
  if (!isGrpc) return { text: String(status), color: String(status)[0]! };
  return status === 0 ? { text: "OK", color: "2" } : { text: `Error ${status}`, color: "5" };
}
