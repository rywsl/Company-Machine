import { expect, test } from "bun:test";
import { LOCAL_PATH, REDACTED, sanitizePortableText, sanitizePortableValue } from "../src/portable-sanitizer";

test("sanitizes prompt credentials, host paths, and configured secret values", () => {
  const secret = "prompt-secret-value";
  const value = sanitizePortableValue({
    task: `Call https://user:password@example.test/run?api_key=${secret} token=${secret}`,
    factory_contract: `workspace=C:\\private\\factory\\out secret: ${secret}`,
    nested: { api_key: secret, authorization: secret, prompt: `api_key: ${secret}` },
    reference: "cas://sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  }, [secret]);

  expect(value).toEqual({
    task: `Call https://example.test/run token=${REDACTED}`,
    factory_contract: `workspace=${LOCAL_PATH} secret: ${REDACTED}`,
    nested: { prompt: `api_key: ${REDACTED}` },
    reference: "cas://sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
});

test("sanitizes secrets that cross text chunk boundaries", () => {
  const secret = "cross-chunk-secret";
  const chunks = ["operator task: ", secret.slice(0, 8), secret.slice(8), " after"];
  expect(sanitizePortableText(chunks.join(""), [secret])).toBe(`operator task: ${REDACTED} after`);
});
