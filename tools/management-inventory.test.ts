import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { managementInventory } from "./management-inventory";

test("maintenance inventory counts a legacy factory without publishing rows or writing to its database", async () => {
  const root = mkdtempSync(join(tmpdir(),"mao-inventory-"));
  try {
    const file = join(root,"factory.db");
    const db = new Database(file,{create:true});
    db.exec("CREATE TABLE unit_runs(status TEXT); INSERT INTO unit_runs VALUES ('running'); CREATE TABLE projects(name TEXT); INSERT INTO projects VALUES ('private-data')");
    db.close();
    const before = readFileSync(file);
    const inventory = await managementInventory(root);
    expect(inventory).toMatchObject({counts:{projects:1,unit_runs:1},running:true,snapshotVerified:false});
    expect(JSON.stringify(inventory)).not.toContain("private-data");
    expect(readFileSync(file).equals(before)).toBe(true);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
