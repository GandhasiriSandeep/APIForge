import { applyParams, readParams, type Param } from "./query";

const p = (key: string, value: string, enabled = true): Param => ({ key, value, enabled });

test("reads the query string into rows", () => {
  expect(readParams("https://x.test/a?page=2&q=a=b&flag", [])).toEqual([p("page", "2"), p("q", "a=b"), p("flag", "")]);
  expect(readParams("https://x.test/a", [])).toEqual([]);
});

test("leaves variables and encoded text exactly as typed", () => {
  const url = "{{baseUrl}}/a?id={{orderId}}&q=a%20b";
  const params = readParams(url, []);
  expect(params).toEqual([p("id", "{{orderId}}"), p("q", "a%20b")]);
  expect(applyParams(url, params)).toBe(url);
});

test("switched-off rows survive an edit to the URL", () => {
  const before = [p("a", "1"), p("off", "x", false), p("b", "2")];
  expect(readParams("/x?a=9&b=2", before)).toEqual([p("a", "9"), p("off", "x", false), p("b", "2")]);
});

test("writes only enabled, non-empty rows and keeps the fragment", () => {
  expect(applyParams("/x?old=1#top", [p("a", "1"), p("b", "2", false), p("", "")])).toBe("/x?a=1#top");
  expect(applyParams("/x?old=1", [])).toBe("/x");
});
