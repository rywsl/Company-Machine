[简体中文](../zh-CN/business-archives.md) · **English** · [日本語](../ja/business-archives.md) · [한국어](../ko/business-archives.md) · [Français](../fr/business-archives.md) · [Deutsch](../de/business-archives.md) · [Español](../es/business-archives.md) · [Português (BR)](../pt-BR/business-archives.md) · [Русский](../ru/business-archives.md)

# Orchestration archives

## Export

In the Web factory canvas, select production units to export their orchestration as one ZIP. You can also export a single business as a TAR. The Web archive retains portable orchestration definitions, business records, attachments, and data from configured resources. It skips the general redaction rules and model review. The target starts with fresh sessions and queues and uses its own host connections.

Vault credentials are removed from the archive. The archive keeps credential requests and random identifiers that track where the credentials belong. When supported text, attachments, or database records contain a known credential value or reference, its location carries a placeholder.

**The archive is unencrypted.** Ordinary business content can contain sensitive information that was never registered in the vault. Deliver it only to recipients who are authorized to receive the data.

## Import

1. Upload the ZIP or TAR in the target factory's Web App. It verifies the complete file set, checksums, and archive structure. The Web client computes a SHA-256 digest of the entire file. During a chunked upload the server verifies the chunks and checks the assembled file against that digest.
2. If restoring content requires credentials, import pauses and displays the existing credential notification card. Enter target credentials only for packages from a trusted source. If validation fails, retry in the same card.
3. After validation and a confirmed write to the target vault, the installer writes the buyer's credentials back to the corresponding locations in business content, files, or database records. The uploaded archive stays unchanged. Required credentials used only at run time can also be supplied through the existing notification card after installation.
4. Complete resource rebinding, runtime configuration, and buyer acceptance. Every member of a multi-business ZIP must pass acceptance before the bundle can run.

When a member only contains a copy of another member's credential in its content or files, the installer records a link to the same vault entry in a separate credentials project. This lets the member be exported independently without granting an Operator access to that entry.

If a replacement creates duplicate keys in the package body or a JSON attachment, the installer reopens the affected credential card. Change the conflicting value and retry. Other saved credentials are retained.

If upload or installation is interrupted, select the same file again to resume an import that is still active. If the import has expired, upload the file and enter the credentials again.

## Acceptance and rollback

Open buyer acceptance from a production unit. For a multi-member ZIP, this opens the entire bundle. Enter the parameters and materials, start acceptance, then check the result. The open panel uses the original settings for that check even if you edit the form. After closing or refreshing the page, reopen the panel and enter the original parameters, materials and Registry bindings to check the latest run.

The service resumes dispatching queued acceptance work after a restart. Checking the result also dispatches any work still queued for the same run. You do not need to start a new run.

Members may finish their runs at different times. Once every member passes, the factory enables the whole bundle and restores previously enabled ingress and delivery connections together. If a check fails, review the resources and run settings.

Before the bundle passes acceptance, an administrator can roll back the import. This archives and hides its production units, cancels queued and active acceptance runs, and disables connectors. Retry rollback if stopping a worker was interrupted. External actions already performed cannot be undone by rollback. Accepted installations cannot be rolled back. Import a rolled-back bundle again to start a new installation.

## Storage and restore limits

- Machine Git history supports replacing credentials in file contents and commit messages. Export stops if a known credential appears in a branch name, a file name, or an author or committer identity.
- Native PostgreSQL restore first verifies the original dump against a trusted signature or a locally pinned digest. Managed Machine PostgreSQL requires the archive signature. PostgreSQL receives a temporary copy with the buyer credentials filled in. Resources stay pending if credentials are missing. Export does not change the source database.
- PostgreSQL text COPY fields support credential substitution. Export fails if it finds a known credential in a location it cannot safely restore, such as SQL definitions, catalog metadata, large objects, or hex-encoded bytea. Move the credential out of that location and export again. Database migration leaves active source connections and transactions behind.
- A consistent snapshot of related external resources requires a configured write barrier. Restore uses the target's empty database or an isolated resource area and verifies the result. Rebind omitted resources on the target. If an older archive omits a core runtime definition, export it again from the source factory. See the [business data resource configuration](business-data-resources.md) for deployment details.

## CLI and platform backups

The [CLI archive commands](cli.md) still produce reviewed sharing copies and support `--include-sensitive PATH` to select original data. Platform backups keep their own migration and isolation rules. You can inspect and verify archives offline with the CLI. Use the Web App to import a Web archive that needs credentials filled in.

[Guides](README.md) · [Runtime](runtime.md) · [Upload and credential handling](../../backend/src/archive-transfer.ts)
