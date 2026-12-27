import { diffArrays } from "diff";
import type { RequestContent } from "../lib/api";
import { formatJson } from "../response/format";

export type ComparedLine = { change: "same" | "added" | "removed"; text: string };

/** `real` decides whether a line changed. `text` is what is shown, with typed credentials hidden. */
type Line = { real: string; text: string };

/** The two versions as one list of lines, each marked as kept, added or removed. */
export function compare(before: RequestContent, after: RequestContent): ComparedLine[] {
  const parts = diffArrays(describe(before), describe(after, before), { comparator: (a, b) => a.real === b.real });
  return parts.flatMap((part) =>
    part.value.map(({ text }) => ({ change: part.added ? "added" : part.removed ? "removed" : "same", text }) as const),
  );
}

function describe({ method, url, params, headers, auth, body, grpc }: RequestContent, previous?: RequestContent): Line[] {
  const line = (text: string): Line => ({ real: text, text });
  const row = (noun: string, r: { key: string; value: string; enabled: boolean }) => line(`${noun} ${r.key}: ${r.value}${r.enabled ? "" : " (off)"}`);
  const credential = (label: string, value: string): Line => {
    const isVariable = /^(\{\{[^{}]+\}\}\s*)*$/.test(value);
    return { real: `${label}: ${value}`, text: `${label}: ${isVariable ? value : "••••••••"}` };
  };

  const lines = [
    line(`${method} ${url}`),
    ...(grpc ? [line(`Method: ${grpc.service}/${grpc.method}`)] : []),
    // The ones that are on are already in the URL.
    ...params.filter((p) => !p.enabled).map((p) => row("Parameter", p)),
    ...headers.map((h) => row(grpc ? "Metadata" : "Header", h)),
  ];
  switch (auth.type) {
    case "bearer":
      lines.push(credential("Bearer token", auth.token));
      break;
    case "basic":
      lines.push(line(`Basic auth user: ${auth.username}`), credential("Basic auth password", auth.password));
      break;
    case "apikey":
      lines.push(line(`API key in ${auth.in}: ${auth.key}`), credential("API key value", auth.value));
      break;
  }
  for (const { name, content } of grpc?.protos ?? []) {
    const old = previous?.grpc?.protos.find((p) => p.name === name);
    const isChanged = old !== undefined && old.content !== content;
    lines.push({ real: `${name}\n${content}`, text: `Proto file ${name}${isChanged ? " (contents changed)" : ""}` });
  }
  switch (body.type) {
    case "json":
      lines.push(line(grpc ? "Message" : "Body: JSON"), ...(formatJson(body.content) ?? body.content).split("\n").map(line));
      break;
    case "raw":
      lines.push(line("Body: text"), ...body.content.split("\n").map(line));
      break;
    case "form-data":
      lines.push(line("Body: form-data"), ...body.fields.map((f) => row(f.isFile ? "File" : "Field", f)));
      break;
    case "binary":
      lines.push(line(`Body: file ${body.fileName}`));
      break;
    case "urlencoded":
      lines.push(line("Body: form"), ...body.fields.map((f) => row("Field", f)));
      break;
  }
  return lines;
}
