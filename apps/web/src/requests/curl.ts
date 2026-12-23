import { applyParams, readParams, type Param } from "./query";
import { blankDraft, METHODS, type AuthDraft, type FormRow, type Method, type RequestDraft } from "./tabs";

export const isCurl = (text: string) => /^\s*(\$\s+)?curl(\.exe)?(\s|\\\r?\n)+\S/i.test(text);

const FORM = "application/x-www-form-urlencoded";

// Long name of each short option.
const SHORT: Record<string, string> = {
  X: "request", H: "header", d: "data", u: "user", b: "cookie", A: "user-agent", e: "referer", F: "form", T: "upload-file",
  G: "get", I: "head", k: "insecure", E: "cert", x: "proxy", o: "output", m: "max-time", w: "write-out", c: "cookie-jar",
  D: "dump-header", r: "range", K: "config", U: "proxy-user", C: "continue-at", y: "speed-time", Y: "speed-limit", z: "time-cond", P: "ftp-port", Q: "quote", t: "telnet-option",
};
// Options with a value that make no difference here.
const IGNORED_WITH_VALUE = new Set([
  "output", "max-time", "connect-timeout", "write-out", "cookie-jar", "dump-header", "retry", "retry-delay", "retry-max-time", "max-redirs",
  "speed-time", "speed-limit", "limit-rate", "keepalive-time", "stderr", "trace", "trace-ascii", "output-dir", "max-filesize",
]);
// Options with a value that would change the request.
const UNSUPPORTED_WITH_VALUE = new Set([
  "cert", "key", "cacert", "capath", "cert-type", "key-type", "pass", "proxy", "proxy-user", "proxy-header", "config",
  "range", "resolve", "connect-to", "unix-socket", "interface", "aws-sigv4", "oauth2-bearer", "ciphers", "continue-at", "time-cond", "ftp-port", "quote",
  "telnet-option", "request-target", "socks5", "socks5-hostname", "noproxy", "tls-max", "url-query",
]);
const UNSUPPORTED = new Set(["insecure", "digest", "ntlm", "negotiate", "anyauth", "path-as-is"]);
const READ_WITH_VALUE = new Set([
  "request", "header", "data", "data-raw", "data-ascii", "data-binary", "data-urlencode", "json", "user", "cookie", "user-agent", "referer", "url",
  "form", "form-string", "upload-file",
]);

/** Reads a cURL command, as copied from a terminal, API docs or a browser. */
export function parseCurl(command: string): { draft: RequestDraft; warnings: string[] } {
  const words = split(command.trim().replace(/^\$\s+/, "")).slice(1);
  const warnings = new Set<string>();
  const urls: string[] = [];
  const headers: Param[] = [];
  const data: string[] = [];
  const dataFiles: string[] = [];
  const form: FormRow[] = [];
  const flags = new Set<string>();
  let method: string | undefined;
  let auth = blankDraft().auth;
  let hasData = false;

  function apply(name: string, value: string) {
    switch (name) {
      case "request":
        method = value;
        break;
      case "url":
        urls.push(value);
        break;
      case "header":
        if (value.startsWith("@")) warnings.add(`The headers in the file ${value.slice(1)} were left out.`);
        else headers.push(readHeader(value));
        break;
      case "user": {
        const [username = "", ...password] = value.split(":");
        auth = { ...auth, type: "basic", username, password: password.join(":") };
        break;
      }
      case "cookie":
        // Without "=" it is the name of a file.
        if (value.includes("=")) headers.push({ key: "Cookie", value, enabled: true });
        else warnings.add(`The cookies in the file ${value} were left out.`);
        break;
      case "user-agent":
        headers.push({ key: "User-Agent", value, enabled: true });
        break;
      case "referer":
        headers.push({ key: "Referer", value, enabled: true });
        break;
      case "json":
        flags.add("json");
      // falls through
      case "data":
      case "data-ascii":
      case "data-binary":
        hasData = true;
        if (value.startsWith("@")) dataFiles.push(value.slice(1));
        else data.push(value);
        break;
      case "data-raw":
        hasData = true;
        data.push(value);
        break;
      case "data-urlencode":
        hasData = true;
        data.push(encodeData(value));
        break;
      case "form":
        form.push(readField(value, (message) => warnings.add(message)));
        break;
      case "form-string":
        form.push(textField(value));
        break;
      case "upload-file":
        flags.add(name);
        dataFiles.push(value);
        break;
      default:
        if (UNSUPPORTED_WITH_VALUE.has(name)) warnings.add(`The option --${name} was left out, because it is not supported here.`);
    }
  }
  const takesValue = (name: string) => READ_WITH_VALUE.has(name) || IGNORED_WITH_VALUE.has(name) || UNSUPPORTED_WITH_VALUE.has(name);
  const setFlag = (name: string) => {
    flags.add(name);
    if (UNSUPPORTED.has(name)) warnings.add(`The option --${name} was left out, because it is not supported here.`);
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const next = () => {
      if (i + 1 >= words.length) throw new Error(`This cURL command has nothing after ${word}.`);
      return words[++i]!;
    };
    if (word === "--next") {
      warnings.add("Only the first request of this command was opened.");
      break;
    } else if (word.startsWith("--")) {
      const name = word.slice(2);
      if (takesValue(name)) apply(name, next());
      else setFlag(name);
    } else if (word.startsWith("-") && word.length > 1) {
      // "-sXPOST" is -s and -X with the value POST.
      for (let at = 1; at < word.length; at++) {
        const name = SHORT[word[at]!] ?? word[at]!;
        if (takesValue(name)) {
          apply(name, word.slice(at + 1) || next());
          break;
        }
        setFlag(name);
      }
    } else {
      urls.push(word);
    }
  }

  const url = urls[0]?.trim();
  if (!url) throw new Error("This cURL command has no URL.");
  if (urls.length > 1) warnings.add("This command has several URLs. Only the first was opened.");

  const isGet = flags.has("get");
  const sendsBody = (hasData && !isGet) || form.length > 0;
  const chosen = (method ?? (flags.has("head") ? "HEAD" : flags.has("upload-file") ? "PUT" : sendsBody ? "POST" : "GET")).toUpperCase();
  if (!(METHODS as readonly string[]).includes(chosen)) throw new Error(`The method ${chosen} is not supported.`);

  const draft: RequestDraft = { ...blankDraft(), method: chosen as Method, url, headers, auth };
  if (auth.type === "none") Object.assign(draft, takeAuth(headers));
  if (form.length) {
    draft.body = { ...draft.body, type: "form-data", form };
  } else if (dataFiles.length === 1 && !data.length && !isGet) {
    if (!flags.has("upload-file")) setDefaultHeaders(draft, flags.has("json"));
    draft.body = { ...draft.body, type: "binary", fileName: baseName(dataFiles[0]!) };
  } else {
    for (const file of dataFiles) warnings.add(`The data in the file ${file} was left out. Paste it under Body.`);
  }
  const files = [...form.filter((f) => f.isFile).map((f) => f.value), draft.body.type === "binary" ? draft.body.fileName : ""].filter(Boolean);
  if (files.length) warnings.add(`Choose ${files.join(", ")} under Body before you send. A command only has the names of files.`);

  if (data.length && isGet) draft.url = applyParams(url, [...readParams(url, []), ...readParams(`?${data.join("&")}`, [])]);
  else if (data.length) setBody(draft, flags.has("json") ? data.join("") : data.join("&"), flags.has("json"));
  draft.params = readParams(draft.url, []);
  return { draft, warnings: [...warnings] };
}

const baseName = (path: string) => path.split(/[/\\]/).at(-1)!;

function textField(text: string): FormRow {
  const eq = text.indexOf("=");
  return { key: eq < 0 ? text : text.slice(0, eq), value: eq < 0 ? "" : text.slice(eq + 1), enabled: true, isFile: false };
}

/** Reads "name=text", "name=@file" and the options after it, such as ";type=image/png". */
function readField(text: string, warn: (message: string) => void): FormRow {
  const field = textField(text);
  const [, value = "", options = ""] = /^("(?:\\.|[^"\\])*"|.*?)((?:;\s*(?:type|filename|headers|encoder)=.*)?)$/s.exec(field.value.replace(/^[@<]/, "")) ?? [];
  const content = /^".*"$/s.test(value) ? value.slice(1, -1).replace(/\\(["\\])/g, "$1") : value;
  if (field.value.startsWith("@")) {
    const name = /;\s*filename="?([^";]+)/.exec(options)?.[1] ?? baseName(content);
    return { ...field, value: name, isFile: true };
  }
  if (field.value.startsWith("<")) {
    warn(`The text in the file ${content} was left out. Paste it under Body.`);
    return { ...field, value: "" };
  }
  if (/;\s*type=/.test(options)) warn("The content type of single form-data fields was left out.");
  return { ...field, value: content };
}

/** Headers that curl adds by itself when it sends data. */
function setDefaultHeaders(draft: RequestDraft, isJson: boolean) {
  const has = (name: string) => draft.headers.some((h) => h.key.toLowerCase() === name);
  const add = (key: string, value: string) => {
    if (!has(key.toLowerCase())) draft.headers = [...draft.headers, { key, value, enabled: true }];
  };
  if (isJson) add("Accept", "application/json");
  add("Content-Type", isJson ? "application/json" : FORM);
}

function readHeader(text: string): Param {
  const colon = text.indexOf(":");
  // "Name;" is how curl sends a header without a value.
  if (colon < 0) return { key: text.replace(/;$/, "").trim(), value: "", enabled: true };
  return { key: text.slice(0, colon).trim(), value: text.slice(colon + 1).trim(), enabled: true };
}

/** Moves a bearer token or basic credentials from the headers to Auth. */
function takeAuth(headers: Param[]): { headers: Param[]; auth: AuthDraft } {
  const { auth } = blankDraft();
  const header = headers.find((h) => h.key.toLowerCase() === "authorization");
  const [, scheme = "", credentials = ""] = /^(bearer|basic)\s+(\S.*)$/i.exec(header?.value ?? "") ?? [];
  const rest = headers.filter((h) => h !== header);
  if (scheme.toLowerCase() === "bearer") return { headers: rest, auth: { ...auth, type: "bearer", token: credentials } };
  if (scheme) {
    const decoded = decodeBase64(credentials);
    const colon = decoded?.indexOf(":") ?? -1;
    if (decoded && colon >= 0) return { headers: rest, auth: { ...auth, type: "basic", username: decoded.slice(0, colon), password: decoded.slice(colon + 1) } };
  }
  return { headers, auth };
}

function decodeBase64(text: string) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

function setBody(draft: RequestDraft, content: string, isJson: boolean) {
  const find = (name: string) => draft.headers.find((h) => h.key.toLowerCase() === name);
  const type = find("content-type")?.value ?? "";
  if (isJson && !find("accept")) draft.headers = [...draft.headers, { key: "Accept", value: "application/json", enabled: true }];

  if (/[/+]json/i.test(type) || (isJson && !type)) {
    draft.body = { ...draft.body, type: "json", content };
  } else if ((!type || type.startsWith(FORM)) && content.split("&").every((pair) => /^[^={}[\]"]+=/.test(pair) || /^\{\{[^{}]+\}\}=/.test(pair))) {
    const fields = [...new URLSearchParams(content)].map(([key, value]) => ({ key, value, enabled: true }));
    draft.body = { ...draft.body, type: "urlencoded", fields };
  } else {
    if (!type) draft.headers = [...draft.headers, { key: "Content-Type", value: FORM, enabled: true }];
    draft.body = { ...draft.body, type: "raw", content };
  }
}

/** "name=text" encodes only the text, and "=text" or "text" all of it. */
function encodeData(value: string) {
  const eq = value.indexOf("=");
  if (eq <= 0) return encodeURIComponent(value.slice(eq + 1));
  return `${value.slice(0, eq)}=${encodeURIComponent(value.slice(eq + 1))}`;
}

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", a: "\x07", b: "\b", f: "\f", v: "\v", e: "\x1b", "0": "\0" };

/** Splits a command into words like a shell does, up to a pipe, redirect or the next command. */
function split(command: string): string[] {
  // Windows escapes with ^. Without these, what is left reads like a Unix command.
  const text = /\^"|\^\r?\n/.test(command) ? command.replace(/\^\r?\n/g, " ").replace(/\^([\s\S])/g, "$1") : command;
  const words: string[] = [];
  let word: string | null = null;
  let i = 0;

  const until = (quote: string, readEscape: () => string) => {
    let value = "";
    while (text[i] !== quote) {
      if (i >= text.length) throw new Error("This cURL command has a quote that is not closed.");
      value += text[i] === "\\" ? readEscape() : text[i++];
    }
    i++;
    return value;
  };
  const ansiEscape = () => {
    const coded = /^\\(?:x([0-9a-f]{1,2})|u([0-9a-f]{1,4})|U([0-9a-f]{1,6}))/i.exec(text.slice(i, i + 8));
    if (coded) {
      i += coded[0].length;
      return String.fromCodePoint(Math.min(parseInt(coded[1] ?? coded[2] ?? coded[3]!, 16), 0x10ffff));
    }
    const char = text[i + 1] ?? "";
    i += 2;
    return ESCAPES[char] ?? char;
  };
  const doubleQuoteEscape = () => {
    const char = text[i + 1] ?? "";
    i += 2;
    if (char === "\n") return "";
    return /["\\$`]/.test(char) ? char : `\\${char}`;
  };

  while (i < text.length) {
    const char = text[i]!;
    if (/\s/.test(char)) {
      if (word !== null) words.push(word);
      word = null;
      i++;
    } else if (char === "'") {
      i++;
      word = (word ?? "") + until("'", () => text[i++]!);
    } else if (char === '"') {
      i++;
      word = (word ?? "") + until('"', doubleQuoteEscape);
    } else if (char === "$" && text[i + 1] === "'") {
      i += 2;
      word = (word ?? "") + until("'", ansiEscape);
    } else if (char === "\\") {
      const newline = /^\\\r?\n/.exec(text.slice(i, i + 3));
      if (!newline) word = (word ?? "") + (text[i + 1] ?? "");
      i += newline ? newline[0].length : 2;
    } else if (/[|;<>]/.test(char) || (char === "&" && /^&(&|\s|$)/.test(text.slice(i, i + 2)))) {
      break;
    } else {
      word = (word ?? "") + char;
      i++;
    }
  }
  if (word !== null) words.push(word);
  return words;
}
