import { resolve } from "node:path";
import { managementRetention } from "../backend/src/management-retention";

if(import.meta.main) {
  const root=process.argv[2];
  if(!root || root.startsWith("-") || process.argv.length>4) {
    console.error("Usage: bun run tools/management-retention.ts <offline-factory-directory> [database-path]");
    process.exitCode=2;
  } else {
    try {
      const report=await managementRetention(resolve(root),process.argv[3]);
      console.log(JSON.stringify(report,null,2));
      if(!report.ok)process.exitCode=1;
    } catch {
      // Avoid leaking private paths and SQLite diagnostics into a shared report.
      console.error(JSON.stringify({ok:false,policy:"retain-all",code:"RETENTION_INSPECTION_FAILED"}));
      process.exitCode=1;
    }
  }
}
