import { expect, test } from "bun:test";
import { ArchiveJsonStrings } from "../src/archive-json-strings";

function oneByteAtATime(source: string, transform: ArchiveJsonStrings): Buffer {
  const parts: Uint8Array[] = [];
  for (const byte of Buffer.from(source)) parts.push(transform.push(Uint8Array.of(byte)));
  parts.push(transform.push(new Uint8Array(), true));
  return Buffer.concat(parts);
}

test("archive JSON strings match decoded keys and values across UTF-8 and escape boundaries", () => {
  const credential = '凭据"\\🔒';
  const replacement = 'ref:"🗝️"\\\r\n';
  const escapedCredential = '"\\u51ed据\\"\\\\🔒"';
  const unchanged = String.raw`"\u0061\/b\uD83D\uDD12"`;
  const input = `{ ${escapedCredential}: ${escapedCredential}, "keep": ${unchanged}, "n": 9007199254740993, "null": null }\r\n`
    + `{"t":true,"f":false,"exponent":1.00e+03,"other":${unchanged}}\r\n`;
  const transform = new ArchiveJsonStrings((value) => value === credential ? replacement : value);
  const expected = Buffer.from(input.replaceAll(escapedCredential, JSON.stringify(replacement)));
  expect(oneByteAtATime(input, transform)).toEqual(expected);
  expect(transform.changed).toBe(true);
  const singleChunk = new ArchiveJsonStrings((value) => value === credential ? replacement : value);
  expect(Buffer.from(singleChunk.push(Buffer.from(input), true))).toEqual(expected);
});

test("archive JSON strings preserve unchanged bytes and skip non-string literals", () => {
  const input = '\ufeff{\r\n "a": "\\u005c", "b": "", "c": -0.0e+0, "d": true, "e": null, "f": false\r\n}\r\n';
  const seen: string[] = [];
  const transform = new ArchiveJsonStrings((value) => {
    seen.push(value);
    return value;
  });
  expect(oneByteAtATime(input, transform)).toEqual(Buffer.from(input));
  expect(seen).toEqual(["a", "\\", "b", "", "c", "d", "e", "f"]);
  expect(transform.changed).toBe(false);
});

test("archive JSON strings retain incomplete bytes when the caller reuses the input buffer", () => {
  const transform = new ArchiveJsonStrings((value) => value);
  const bytes = Buffer.from('"pa');
  expect(transform.push(bytes).length).toBe(0);
  bytes.fill(0);
  expect(Buffer.from(transform.push(Buffer.from('rt"'), true)).toString()).toBe('"part"');
});

test("archive JSON strings reject malformed tokens without exposing their contents", () => {
  const cases = [
    Buffer.from(String.raw`"fixture\q"`),
    Buffer.from(String.raw`"fixture\u0XX0"`),
    Buffer.from('"fixture\n"'),
    Buffer.concat([Buffer.from('"fixture'), Uint8Array.of(0xff, 0x22)]),
    Buffer.from('"fixture\\'),
  ];
  for (const input of cases) {
    const transform = new ArchiveJsonStrings(() => { throw new Error("malformed input reached the callback"); });
    expect(() => {
      for (const byte of input) transform.push(Uint8Array.of(byte));
      transform.push(new Uint8Array(), true);
    }).toThrow(/^invalid JSON string in archive$/);
  }
});
