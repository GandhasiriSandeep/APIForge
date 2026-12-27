import { parseCurl } from "./curl";
import { blankDraft, type RequestDraft } from "./tabs";
import { toCurl } from "./to-curl";

const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });
const draft = (over: Partial<RequestDraft> = {}): RequestDraft => ({ ...blankDraft(), url: "https://x.test/a", ...over });
const body = (over: Partial<RequestDraft["body"]>) => ({ ...blankDraft().body, ...over });
const auth = (over: Partial<RequestDraft["auth"]>) => ({ ...blankDraft().auth, ...over });
const curl = (over: Partial<RequestDraft> = {}, variables = {}) => toCurl(draft(over), new Map(Object.entries(variables))).command;

test("writes the method only when curl would choose another", () => {
  expect(curl()).toBe("curl --location 'https://x.test/a'");
  expect(curl({ method: "DELETE" })).toBe("curl --location --request DELETE 'https://x.test/a'");
  expect(curl({ method: "HEAD" })).toBe("curl --location --head 'https://x.test/a'");
  expect(curl({ method: "POST" })).toContain("--request POST");
  const json = body({ type: "json", content: "{}" });
  expect(curl({ method: "POST", body: json })).not.toContain("--request");
  expect(curl({ method: "GET", body: json })).toContain("--request GET");
});

test("headers, auth and body are written like APIForge sends them", () => {
  expect(curl({
    method: "POST", headers: [row("X-A", "it's"), row("X-Empty", ""), row("X-Off", "1", false)],
    auth: auth({ type: "bearer", token: "t" }), body: body({ type: "json", content: '{"a":\n1}' }),
  })).toBe(`curl --location 'https://x.test/a' \\
  --header 'X-A: it'\\''s' \\
  --header 'X-Empty;' \\
  --header 'Authorization: Bearer t' \\
  --header 'Content-Type: application/json' \\
  --data-raw '{"a":\n1}'`);
  expect(curl({ auth: auth({ type: "basic", username: "u", password: "p:w" }) })).toContain("--user 'u:p:w'");
  expect(curl({ auth: auth({ type: "apikey", key: "k", value: "a b", in: "query" }), url: "https://x.test/a?x=1#h" })).toContain("'https://x.test/a?x=1&k=a%20b#h'");
  // A header that was typed wins, as it does when sending.
  const typed = curl({ headers: [row("authorization", "Custom x")], auth: auth({ type: "basic", username: "u", password: "p" }) });
  expect(typed).toContain("authorization: Custom x");
  expect(typed).not.toContain("--user");
});

test("curl must not read brackets in a URL as a range", () => {
  expect(curl({ url: "https://x.test/a?ids[]=1" })).toContain("--globoff");
});

test("variables are filled in, except secret and unknown ones", () => {
  const variables = { host: { value: "{{sub}}.x.test" }, sub: { value: "api" }, token: { value: null }, loop: { value: "{{loop}}" } };
  const { command, left } = toCurl(
    draft({ url: "https://{{host}}/{{nope}}/{{loop}}", auth: auth({ type: "bearer", token: "{{ token }}" }) }),
    new Map(Object.entries(variables)),
  );
  expect(command).toContain("https://api.x.test/{{nope}}/{{loop}}");
  expect(command).toContain("Bearer {{ token }}");
  expect(left).toEqual(["nope", "loop", "token"]);
});

test.each<[string, Partial<RequestDraft>]>([
  ["a form", { method: "POST", body: body({ type: "urlencoded", fields: [row("a", "1&2"), row("é @", "=x")] }) }],
  ["form-data", { method: "POST", body: body({ type: "form-data", form: [{ ...row("a", "@x;type=y"), isFile: false }, { ...row("f", 'a "b".png'), isFile: true }] }) }],
  ["text", { method: "PUT", headers: [row("Content-Type", "application/xml")], body: body({ type: "raw", content: "@a\n'b' $c `d` \\e" }) }],
  ["a file", { method: "POST", headers: [row("Content-Type", "image/png")], body: body({ type: "binary", fileName: "a.png" }) }],
])("%s survives being copied and pasted", (_what, over) => {
  expect(parseCurl(curl(over)).draft).toEqual(draft(over));
});

test("a request from someone else cannot add options or name files elsewhere", () => {
  expect(curl({ url: "-Kevil" })).toContain("--url '-Kevil'");
  expect(curl({ headers: [row("@/etc/passwd", "x")] })).not.toContain("passwd");
  expect(curl({ method: "POST", body: body({ type: "binary", fileName: "/etc/passwd" }) })).toContain("--data-binary '@passwd'");
  expect(curl({ method: "POST", body: body({ type: "form-data", form: [{ ...row("f", "../x/passwd"), isFile: true }] }) })).toContain(`'f=@"passwd"'`);
});
