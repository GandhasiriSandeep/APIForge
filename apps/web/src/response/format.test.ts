import { formatBytes, formatJson } from "./format";

test("indents JSON", () => {
  expect(formatJson('{"a":[1,{"b":null}],"c":{},"d":[ ]}')).toBe(
    ["{", '  "a": [', "    1,", "    {", '      "b": null', "    }", "  ],", '  "c": {},', '  "d": []', "}"].join("\n"),
  );
  expect(formatJson(' "x" ')).toBe('"x"');
});

test("keeps every value exactly as the server wrote it", () => {
  const text = formatJson('{"id":12345678901234567890,"price":1.10,"s":"a\\u00e9 \\"{,:}\\"","dup":1,"dup":2}')!;
  for (const part of ["12345678901234567890", "1.10", '"a\\u00e9 \\"{,:}\\""', '"dup": 1', '"dup": 2']) expect(text).toContain(part);
});

test("returns null for anything that is not JSON", () => {
  expect(formatJson("<p>hi</p>")).toBeNull();
  expect(formatJson("")).toBeNull();
  expect(formatJson('{"a":')).toBeNull();
});

test("sizes read naturally", () => {
  expect([0, 999, 1500, 2_500_000].map(formatBytes)).toEqual(["0 B", "999 B", "1.5 KB", "2.5 MB"]);
});
