import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CompositionCredentials, linkedCredentials, restoreLinkedCredentials } from "../src/archive-linked-credentials";
import { LocalBlobProvider } from "../src/providers";
import { digestBytes } from "../src/legacy/foundation";

async function withBlobs(run: (blob: LocalBlobProvider) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "mao-linked-"));
  try { await run(new LocalBlobProvider(root)); }
  finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
}

test("linked credentials survive repeated binary matches across chunk boundaries and JSON escape changes", () => withBlobs(async blob => {
  const seller = "seller-token";
  const sellerRef = "vault://secret/old-material";
  const buyer = 'buyer-\\key-"密钥"';
  const buffer = (token: string) => Buffer.concat([Buffer.alloc(256 * 1024 - 3).fill(0xff), Buffer.from(token + token), Buffer.from([0x00])]);
  const binary = await blob.put(buffer(seller));
  const json = Buffer.from(' { "label" : "seller-\\u0074oken", "a":1.00 }\r\n{"v":"seller-token"}\r\n');
  const jsonId = await blob.put(json);
  const credentials = new CompositionCredentials();
  const id = credentials.register(sellerRef, seller, "SERVICE_KEY", "Owner " + seller);
  const files = [{ path: "notes.jsonl", ref: "cas://" + jsonId, size: json.length },
    { path: "notes.bin", ref: "cas://" + binary, size: buffer(seller).length }];
  const docs = [{ records: [{ files }], system: { metadata: { [seller]: sellerRef, inline: "before " + seller + " after", password: "raw" } } }];
  await credentials.detach(docs, blob);
  expect(JSON.stringify(docs)).not.toContain(seller);
  expect(JSON.stringify(docs)).not.toContain(sellerRef);
  expect(linkedCredentials(docs)).toEqual([{ id, name: "SERVICE_KEY", projectName: undefined }]);
  for (const { ref } of docs[0].records[0].files) expect(Buffer.from(await blob.get(ref.slice(6))).includes(seller)).toBe(false);
  const vaultRef = "vault://secret/new-material";
  await restoreLinkedCredentials(docs, blob, new Map([[id, { value: buyer, vaultRef }]]));
  const output = docs[0].records[0].files;
  expect(docs[0].system.metadata).toEqual({ [buyer]: vaultRef, inline: "before " + buyer + " after", password: "raw" });
  const expected = ' { "label" : ' + JSON.stringify(buyer) + ', "a":1.00 }\r\n{"v":' + JSON.stringify(buyer) + '}\r\n';
  expect(Buffer.from(await blob.get(output[0].ref.slice(6))).toString()).toBe(expected);
  expect(output[1]).toEqual({ ...files[1], ref: "cas://" + digestBytes(buffer(buyer)), size: buffer(buyer).length });
  expect(Buffer.from(await blob.get(binary))).toEqual(buffer(seller));
}));

test("linked credentials cannot clobber keys or corrupt the linking IDs and schema", () => withBlobs(async blob => {
  const credentials = new CompositionCredentials();
  expect(() => credentials.register("", "private", "EXAMPLE")).toThrow("reference");
  const id = credentials.register("vault://secret/source", "a", "EXAMPLE");
  const docs = [{ schema: "mao.business-system/1", projects: [{ secretRequests: [{ credentialId: id }] }],
    system: { metadata: { a: "first", keep: "second" } } }];
  await credentials.detach(docs, blob);
  expect(docs[0].schema).toBe("mao.business-system/1");
  expect(docs[0].projects[0].secretRequests[0].credentialId).toBe(id);
  await expect(restoreLinkedCredentials(docs, blob, new Map([[id, { value: "keep", vaultRef: "vault://secret/buyer" }]])))
    .rejects.toThrow("conflicting linked archive keys");
}));
