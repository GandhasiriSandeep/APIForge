import { isCurl, parseCurl } from "./curl";

const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });
const draft = (command: string) => parseCurl(command).draft;

test("recognizes a cURL command", () => {
  for (const yes of ["curl https://x.test", "  curl -X POST x", "$ curl x", "curl.exe x", "curl \\\n x"]) expect(isCurl(yes)).toBe(true);
  for (const no of ["https://x.test/curl", "curl", "curly x", "https://curl.se"]) expect(isCurl(no)).toBe(false);
});

test("reads the method, URL and headers", () => {
  expect(draft(`curl -X PUT 'https://x.test/a?b=1&c' -H 'X-A: 1' --header "X-B:two words" -H 'X-Empty;'`)).toMatchObject({
    method: "PUT",
    url: "https://x.test/a?b=1&c",
    params: [row("b", "1"), row("c", "")],
    headers: [row("X-A", "1"), row("X-B", "two words"), row("X-Empty", "")],
    body: { type: "none" },
  });
  expect(draft("curl x.test")).toMatchObject({ method: "GET", url: "x.test" });
  expect(draft("curl -I x.test").method).toBe("HEAD");
});

test("reads quotes, escapes and line continuations like a shell", () => {
  const body = (command: string) => draft(command).body.content;
  expect(body(`curl x \\\n  -H 'content-type: text/plain' \\\r\n  -d 'it'\\''s "ok"'`)).toBe(`it's "ok"`);
  expect(body(`curl x -H 'content-type: text/plain' -d "a \\"b\\" \\$c \\d"`)).toBe(`a "b" $c \\d`);
  expect(body(`curl x -H 'content-type: text/plain' -d $'a\\n\\'b\\' \\u00e9\\x41'`)).toBe("a\n'b' éA");
  expect(() => draft("curl 'x")).toThrow(/quote/);
});

test("reads what Chrome copies on Windows", () => {
  const command = 'curl ^"https://x.test/a?b=1^&c=2^" ^\r\n  -H ^"content-type: application/json^" ^\r\n  --data-raw ^"^{^\\^"a^\\^":1^}^"';
  expect(draft(command)).toMatchObject({ method: "POST", url: "https://x.test/a?b=1&c=2", body: { type: "json", content: '{"a":1}' } });
});

test("short options can be joined together or to their value", () => {
  expect(draft("curl -sSLXDELETE x.test")).toMatchObject({ method: "DELETE", url: "x.test" });
  expect(draft("curl -XPOST -HA:1 x.test")).toMatchObject({ method: "POST", headers: [row("A", "1")] });
});

test("data becomes a JSON, form or raw body", () => {
  expect(draft(`curl x -H 'Content-Type: application/json' -d '{"a":1}'`)).toMatchObject({ method: "POST", body: { type: "json", content: '{"a":1}' } });
  expect(draft(`curl x --json '{"a":1}'`)).toMatchObject({ method: "POST", body: { type: "json" }, headers: [row("Accept", "application/json")] });
  expect(draft("curl x -d a=1 -d 'b=x%20y+z' --data-urlencode 'c=1&2'")).toMatchObject({
    headers: [],
    body: { type: "urlencoded", fields: [row("a", "1"), row("b", "x y z"), row("c", "1&2")] },
  });
  expect(draft("curl x --data-urlencode '=a b'").body).toMatchObject({ type: "raw", content: "a%20b" });
  // curl sends this type unless told otherwise, whatever the data looks like.
  expect(draft(`curl x -d '{"a":"b=c"}'`)).toMatchObject({ body: { type: "raw", content: '{"a":"b=c"}' }, headers: [row("Content-Type", "application/x-www-form-urlencoded")] });
  expect(draft(`curl x -H 'content-type: application/xml' -d '<a/>'`)).toMatchObject({ body: { type: "raw", content: "<a/>" }, headers: [row("content-type", "application/xml")] });
  expect(draft("curl -G 'x.test/a?z=0#h' -d b=1 -d c=2")).toMatchObject({ method: "GET", url: "x.test/a?z=0&b=1&c=2#h", body: { type: "none" } });
});

test("credentials go to Auth", () => {
  expect(draft("curl -u asha:p:w x")).toMatchObject({ auth: { type: "basic", username: "asha", password: "p:w" }, headers: [] });
  expect(draft("curl -H 'authorization: Bearer {{token}}' x")).toMatchObject({ auth: { type: "bearer", token: "{{token}}" }, headers: [] });
  expect(draft(`curl -H 'Authorization: Basic ${btoa("u:p")}' x`)).toMatchObject({ auth: { type: "basic", username: "u", password: "p" }, headers: [] });
  expect(draft("curl -H 'Authorization: Digest x' x")).toMatchObject({ auth: { type: "none" }, headers: [row("Authorization", "Digest x")] });
});

test("cookies, user agent and referer become headers", () => {
  expect(draft("curl -b 'a=1' -A me --referer r x").headers).toEqual([row("Cookie", "a=1"), row("User-Agent", "me"), row("Referer", "r")]);
});

test("says what it left out, and ignores options that change nothing here", () => {
  const warnings = (command: string) => parseCurl(command).warnings.join("\n");
  expect(warnings("curl -s -L --compressed --max-time 5 -o out.txt --http2 x")).toBe("");
  expect(warnings("curl -F f=@/tmp/a.png x")).toContain("a.png");
  expect(warnings("curl -d @body.json x")).toContain("body.json");
  expect(warnings("curl -d a=1 -d @body.json x")).toContain("left out");
  expect(warnings("curl -F 'a=<notes.txt' x")).toContain("notes.txt");
  expect(warnings("curl -F 'a={};type=application/json' x")).toContain("content type");
  expect(warnings("curl -b cookies.txt x")).toContain("cookies.txt");
  expect(warnings("curl -k x")).toContain("--insecure");
  expect(warnings("curl --cert c.pem x")).toContain("--cert");
  expect(warnings("curl x y")).toContain("first");
});

test("explains what it cannot read", () => {
  expect(() => draft("curl -X POST")).toThrow(/URL/);
  expect(() => draft("curl -X PROPFIND x")).toThrow(/PROPFIND/);
  expect(() => draft("curl x -H")).toThrow(/-H/);
});

test("stops at the end of the command", () => {
  expect(draft("curl x.test/a | jq .")).toMatchObject({ url: "x.test/a" });
  expect(parseCurl("curl x.test/a > out.json").warnings).toEqual([]);
});

test("forms and files", () => {
  const field = (key: string, value: string, isFile: boolean) => ({ key, value, enabled: true, isFile });
  expect(draft(`curl x -F a=1 -F 'f=@"/tmp/a b.png";type=image/png' -F 'g=@c.pdf;filename=d.pdf' --form-string 'h=@i;type=j'`)).toMatchObject({
    method: "POST",
    body: { type: "form-data", form: [field("a", "1", false), field("f", "a b.png", true), field("g", "d.pdf", true), field("h", "@i;type=j", false)] },
  });
  expect(draft("curl x -H 'Content-Type: image/png' --data-binary @/tmp/a.png")).toMatchObject({
    method: "POST", headers: [row("Content-Type", "image/png")], body: { type: "binary", fileName: "a.png" },
  });
  expect(draft("curl x -T a.bin")).toMatchObject({ method: "PUT", headers: [], body: { type: "binary", fileName: "a.bin" } });
  // curl sends this type unless told otherwise.
  expect(draft("curl x -d @a.txt").headers).toEqual([row("Content-Type", "application/x-www-form-urlencoded")]);
});
