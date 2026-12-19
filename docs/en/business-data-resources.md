# Archive the data a business depends on

[Guide index](README.md) · [Orchestration archives](business-archives.md) · [External archive implementation](../../backend/src/external-archive.ts)

## Declare resources for a production line

List resources for each line in `business-resources.json` at the Registry root. Export uses the frozen Registry file and checks its SHA-256 digest. You can also declare the resources in `businessResources` in the business system metadata. If both declarations exist, they must agree.

~~~json
{
  "format": "mao.business-resource-registry/1",
  "lines": {
    "hotspot-video@1": [
      {"id": "operations", "adapter": "postgresql", "required": true},
      {"id": "knowledge", "adapter": "wikibase", "required": true, "dependsOn": ["operations"]}
    ]
  }
}
~~~

## Bind the source and destination

On the hosts running the service and CLI, set `MAO_BUSINESS_RESOURCE_CONFIG` to the path of the administrator’s JSON file. Index `bindings` by **source business system ID**, then resource ID. Adapt the environment variable names in this example to your deployment.

~~~json
{
  "format": "mao.business-resource-config/1",
  "bindings": {
    "source-system-id": {
      "operations": {
        "adapter": "postgresql",
        "source": {
          "dsnEnv": "OPERATIONS_SOURCE_DSN",
          "schema": "production",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a", "redact": ["notes"]}
          ],
          "sequences": ["topics_id_seq"]
        },
        "target": {
          "dsnEnv": "OPERATIONS_TARGET_DSN",
          "schema": "restored_video",
          "tables": [
            {"name": "topics", "identity": ["id"], "scopeColumn": "tenant_id", "scopeValue": "video-a"}
          ],
          "sequences": ["topics_id_seq"]
        }
      },
      "knowledge": {
        "adapter": "wikibase",
        "source": {"apiUrl": "https://old-wiki.example/w/api.php", "entities": ["P1", "Q1", "Q2"]},
        "target": {
          "apiUrl": "https://new-wiki.example/w/api.php",
          "entities": ["P1", "Q1", "Q2"],
          "userEnv": "RESTORE_WIKI_BOT",
          "passwordEnv": "RESTORE_WIKI_BOT_PASSWORD"
        }
      }
    }
  },
  "barriers": {
    "source-system-id": {
      "acquire": ["/srv/hotspot/ops/pause-and-drain", "video-a"],
      "release": ["/srv/hotspot/ops/resume", "video-a"]
    }
  }
}
~~~

## Capture a consistent snapshot

When archiving multiple external resources, configure a write barrier. Before `acquire` returns success, pause and drain all relevant application, database and Wiki writes, including collection and publishing. Use `release` to resume writes. The commands and arguments come from the host. The imported archive carries data only. Without this barrier, multiple configured external resources remain pending binding. A full archive that must include required resources fails.

### PostgreSQL

- **Rows.** The default `rows` mode reads from a read-only, repeatable-read transaction. Run the application’s schema initialization command first to create empty target tables. In `tables` list parents before children in foreign-key order. Use a primary key or non-null unique key for `identity`. Each shared table needs `scopeColumn` and `scopeValue`. Dedicated tables can omit them. PostgreSQL exports text representations of column values. On restore the target checks types, row counts and content digests. For CLI share packages, put only replaceable text columns in `redact`. The adapter protects key and scope columns.
- **Native dumps.** Use `native-database` for a dedicated database or `native-schema` for a dedicated schema. Full archives use `pg_dump`. You can set source `dumpCommand` (`argv`) and target `restoreCommand` as argument arrays. Point the target DSN to an empty database. With `native-schema`, use the same schema name on both ends. `pg_restore` creates the schema and tables. Dumps contain executable database definitions. Configure `signingKeyEnv` on both ends with the same Base64-encoded key of at least 32 bytes for automatic HMAC verification. For one import you can instead set `trustedDumpDigest` to a digest obtained through a trusted channel.
- **Web credentials.** When checking known credentials, the platform processes `COPY` data in a read-only PostgreSQL TAR dump. It handles text fields and JSON strings inside them while preserving other data and structure. Export stops if credentials appear in SQL definitions, native catalog metadata, binary large objects or hexadecimal `bytea`. Move them out of those locations and export again. Import checks the original dump and credential links before inserting buyer values into a temporary copy for `pg_restore`. Missing credentials leave the resource pending binding. Placeholders never become live data.

### Files and Wikibase

Registered business CAS files travel with the platform export. For external files referenced by the database, add a `files` resource to the database’s `dependsOn`. Each source file needs a `key`, absolute `path` and optional `text` flag. Specify a dedicated target `directory` and the same keys in target `files`. The adapter verifies byte digests before publishing the directory atomically. The business Harness can review and redact text files. Full archives can carry binary files.

Wikibase uses the MediaWiki revision API. Include all local Q/P dependencies used by entity relationships. Match the deployment with `itemPrefix`, `itemNamespace`, `propertyPrefix` and `propertyNamespace`. Use a dedicated target Wiki, enable `allowEntityImport` and give the archive account edit and `importupload` rights. XML restore preserves titles, revision content and timestamps. The target records the archive identity as importer and MediaWiki adds an import log revision. To include bytes of locally uploaded `media` in a full archive, grant `upload` on the target. Rebuild search on the target Wiki.

## Verify, rebind and export again

The default CLI share package runs the configured business Harness review on structured content. Web orchestration archives skip this review. A resource is restored only after verification. For an omitted resource, prepare the data on the target, set `adoptExisting: true` in the trusted `target` and rebind. The adapter verifies access and scope. Acceptance stays pending until all required resources are present. If an item starts with `platform/`, export a new archive from a factory containing that state and import it. Rebinding covers external resources only.

Re-export prefers `source` under the new local business ID. It can reuse the previously verified `target` after checking its configuration digest, reading the buyer’s current data. After configuration changes, register the current `source` under the new ID. Use that ID for the multi-resource barrier too. For another CLI share package, list reviewable file keys in the `files` adapter’s target `textFiles`.

Only the host can register trusted local modules by absolute path in `adapterModules`. Default-export an `ExternalResourceAdapter` with `version`, `capture`, `restore` and optional `verifyBinding`. Use `captureBinding` to convert installed target settings when formats differ. Capture writes to the supplied temporary directory and calls `review` for every share-package item before returning the file list. Restore verifies and publishes in isolation. Use `restoreKey` to make retries safe within the same installation.

## Connect a Machine to PostgreSQL

After Foreman approval only the authorized Machine receives `DATABASE_URL`. The platform verifies the login and database through a private loopback port for that instance. Use a standard driver for tables and transactions. For a Bun Machine invoked per call, declare `usesPostgres: true` in `business.machine.publish`. Authorization is checked for that same Machine. If a call ends before a result arrives, MAO retains the request ID and returns `AUTHORED_MACHINE_DATABASE_OUTCOME_UNKNOWN`. Check the business key in SQL to determine whether it committed.

- **Managed.** Set `postgres: { mode: "managed", resourceId: "orders" }`. Point `MAO_MACHINE_POSTGRES_ADMIN_DSN` to a dedicated provisioning server with an account that can create logins, create databases and assign owners. Set `MAO_MACHINE_POSTGRES_KEY` to a persistent, factory-specific Base64-encoded random key of at least 32 bytes. It derives database names, usernames and passwords. Back up this key and the provisioning server. A missing existing resource is reported unavailable to avoid starting with an empty database. Supported modes are `sslmode=verify-full` (default), `require` and `disable`.
- **Prebound.** Set `postgres: { mode: "binding", resourceId: "orders" }`. Under `bindings` for `orders` add `runtime: { "dsnEnv": "ORDERS_MACHINE_DSN" }` alongside archive `source` and `target`. For the first migration add `targetRuntime: { "dsnEnv": "ORDERS_TARGET_MACHINE_DSN" }`. Give the dedicated runtime login only the required table creation and operating privileges. After restore, retain the resource ID, grant local access again and use the target binding.

### Migrate and verify

Full archives transfer managed databases as native whole-database dumps. Web captures configured resources of selected businesses. The CLI lets you choose the scope. MAO pauses participating Machine databases only, rejects new connections, closes idle sessions and waits for active transactions to commit or roll back. If Wikibase, other writers or multiple factory hosts participate, drain their writes within the same window using the host barrier. Live sessions and in-flight transactions do not migrate.

Both ends use the same trusted `MAO_MACHINE_POSTGRES_ARCHIVE_KEY` for signature verification and keep separate provisioning keys. Provide `pg_dump` and `pg_restore` on the host or specify JSON argument arrays in `MAO_MACHINE_POSTGRES_DUMP_COMMAND` and `MAO_MACHINE_POSTGRES_RESTORE_COMMAND`. The destination verifies the archive before allocating a separate database. Execution requires successful restore and verification. If installation fails, MAO removes newly created databases and roles that have not yet been assigned to the business.

If a share package omits a native database, configure `adapter: "machine-postgresql"` under the archived source business ID and resource ID. Set `mode: "native-database"`, `adoptExisting: true` and the archive account’s `dsnEnv` in `target`. Set the Machine login’s `dsnEnv` in `targetRuntime`. Both logins must use the same host, port and database. Use a separate low-privilege runtime login. Once business tables exist, rebind. The Machine can use the database after the platform verifies the binding.
