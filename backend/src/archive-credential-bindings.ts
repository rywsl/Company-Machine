import { isBusinessCredentialName } from "./business-resource-grants";
import type { AsyncStateDatabase } from "./state-database";
import type { ArchiveCredentials } from "./archive-linked-credentials";

export type ArchiveCredentialBinding = {
  unitId: string;
  name: string;
  requestId?: string;
  credentialId?: string;
};

type CredentialOwner = {
  request_project_id: string | null;
  project_metadata: string | null;
  request_metadata: string | null;
};

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseMetadata(value: string | null): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try { return object(JSON.parse(value)); } catch { return undefined; }
}

function ownsCredentialRequest(owner: CredentialOwner, unit: { id: string; projectId: string | null }, name: string): boolean {
  if (!owner.request_project_id) return false;
  if (owner.request_project_id === unit.projectId) return true;
  if (parseMetadata(owner.project_metadata)?.archiveCredentialRequirements !== true) return false;
  const binding = object(parseMetadata(owner.request_metadata)?.archiveBinding);
  return binding?.unitId === unit.id && binding.name === name;
}

/** Carry an owned request ID only when that request is already declared in this archive. */
export async function captureArchiveCredentialBindings(
  db: AsyncStateDatabase, systemId: string, portableRequestIds: ReadonlySet<string>,
  registerGrant?: (ref: string, name: string) => Promise<string>,
): Promise<ArchiveCredentialBinding[]> {
  const rows = await db.query<CredentialOwner & {
    unit_id: string; unit_project_id: string | null; binding_name: string; request_id: string | null; vault_ref: string | null;
  }>(`
    SELECT unit_row.id AS unit_id,unit_row.project_id AS unit_project_id,grant_row.binding_name,
      project_row.id AS request_project_id,project_row.metadata AS project_metadata,request_row.vault_ref,
      CASE WHEN project_row.id IS NOT NULL THEN request_row.id END AS request_id,
      CASE WHEN project_row.id IS NOT NULL THEN request_row.metadata END AS request_metadata
    FROM business_resource_grants AS grant_row
    JOIN business_units AS unit_row ON unit_row.id=grant_row.unit_id
    LEFT JOIN secret_requests AS request_row ON request_row.id=grant_row.resource_id AND request_row.status IN ('requested','available')
    LEFT JOIN projects AS project_row ON project_row.id=request_row.project_id AND project_row.business_system_id=unit_row.business_system_id
    WHERE unit_row.business_system_id=? AND grant_row.kind='secret' AND grant_row.revoked_at IS NULL
    ORDER BY unit_row.id,grant_row.binding_name
  `).all(systemId);
  const bindings: ArchiveCredentialBinding[] = [];
  for (const row of rows) {
    const { unit_id: unitId, unit_project_id: projectId, binding_name: name, request_id: requestId } = row;
    if (!isBusinessCredentialName(name)) continue;
    const owned = requestId && portableRequestIds.has(requestId) && ownsCredentialRequest(row, { id: unitId, projectId }, name);
    if (owned) bindings.push({ unitId, name, requestId });
    else if (registerGrant && row.vault_ref) bindings.push({ unitId, name, credentialId: await registerGrant(row.vault_ref, name) });
    else bindings.push({ unitId, name });
  }
  return bindings;
}

export function validateArchiveCredentialBindings(
  value: unknown, unitIds: Pick<ReadonlySet<string>, "has">, requestIds: Pick<ReadonlySet<string>, "has">,
): ArchiveCredentialBinding[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("invalid archived credential bindings");
  const seen = new Set<string>();
  return value.map((entry: unknown) => {
    const row = object(entry);
    if (!row || Object.keys(row).some((field) => !["unitId", "name", "requestId", "credentialId"].includes(field))) {
      throw new Error("invalid archived credential binding");
    }
    const { unitId, name, requestId, credentialId } = row;
    if (typeof unitId !== "string" || !unitIds.has(unitId) || !isBusinessCredentialName(name)
      || (credentialId !== undefined && (requestId !== undefined || typeof credentialId !== "string" || !credentialId))
      || (requestId !== undefined && (typeof requestId !== "string" || !requestIds.has(requestId)))) {
      throw new Error("invalid archived credential binding");
    }
    const key = JSON.stringify([unitId, name]);
    if (seen.has(key)) throw new Error("duplicate archived credential binding");
    seen.add(key);
    return { unitId, name, ...(typeof requestId === "string" ? { requestId } : {}), ...(typeof credentialId === "string" ? { credentialId } : {}) };
  });
}

/** Run within the import transaction, using maps populated only by this installation. */
export async function restoreArchiveCredentialBindings(db: AsyncStateDatabase, value: unknown, options: {
  systemId: string;
  unitIds: ReadonlyMap<string, string>;
  requestIds: ReadonlyMap<string, string>;
  validatedRequestIds?: ReadonlySet<string>;
  credentials?: ArchiveCredentials;
  timestamp: string;
  uuid: () => string;
}): Promise<void> {
  const { systemId, unitIds, requestIds, timestamp, uuid } = options;
  const bindings = validateArchiveCredentialBindings(value, unitIds, requestIds);
  let requirementsProjectId: string | undefined;
  const requestNames = new Set<string>();
  for (const binding of bindings) {
    const unitId = unitIds.get(binding.unitId)!;
    const unit = await db.query<{ project_id: string | null }>("SELECT project_id FROM business_units WHERE id=? AND business_system_id=?")
      .get(unitId, systemId);
    if (!unit) throw new Error("archived credential unit is outside the installation");
    let requestId: string;
    if (binding.requestId !== undefined) {
      requestId = requestIds.get(binding.requestId)!;
      const owner = await db.query<CredentialOwner>(`
        SELECT project_row.id AS request_project_id,project_row.metadata AS project_metadata,request_row.metadata AS request_metadata
        FROM secret_requests AS request_row
        JOIN projects AS project_row ON project_row.id=request_row.project_id
        WHERE request_row.id=? AND project_row.business_system_id=? AND request_row.status=?
      `).get(requestId, systemId, options.validatedRequestIds?.has(requestId) ? "available" : "requested");
      if (!owner || !ownsCredentialRequest(owner, { id: unitId, projectId: unit.project_id }, binding.name)) {
        throw new Error("archived credential request is outside the binding scope");
      }
    } else {
      if (!requirementsProjectId) {
        requirementsProjectId = uuid();
        await db.query("INSERT INTO projects(id,business_system_id,name,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?)")
          .run(requirementsProjectId, systemId, "导入凭据", JSON.stringify({ archiveCredentialRequirements: true }), timestamp, timestamp);
      }
      let requestName = binding.name;
      for (let index = 2; requestNames.has(requestName); index++) {
        const suffix = "_" + index;
        requestName = binding.name.slice(0, 96 - suffix.length) + suffix;
      }
      requestNames.add(requestName);
      requestId = uuid();
      const linked = binding.credentialId && options.credentials?.get(binding.credentialId);
      if (binding.credentialId && !linked) throw new Error("missing archived grant credential");
      const metadata = { archiveBinding: { unitId, name: binding.name } };
      const vaultRef = linked ? linked.vaultRef : "vault://secret/" + uuid();
      await db.query("INSERT INTO secret_requests(id,project_id,name,vault_ref,status,metadata,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
        .run(requestId, requirementsProjectId, requestName, vaultRef, linked ? "available" : "requested", JSON.stringify(metadata), timestamp, timestamp);
    }
    await db.query("INSERT INTO business_resource_grants(unit_id,binding_name,kind,resource_id,revoked_at,updated_at) VALUES (?,?,'secret',?,NULL,?)")
      .run(unitId, binding.name, requestId, timestamp);
  }
}
