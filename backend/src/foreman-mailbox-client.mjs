import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const requestIdPattern = /^r-[0-9a-f]{32}$/;
export const operationPattern = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const defaultTimeoutMs = 60_000;
const defaultPollIntervalMs = 50;

function mailboxRoot() {
  const root = process.env.MAO_FOREMAN_MAILBOX?.trim();
  if (!root) throw new Error("MAO_FOREMAN_MAILBOX is not configured");
  return root;
}

function requestId() {
  return `r-${randomUUID().replaceAll("-", "")}`;
}

function validateArguments(op, args) {
  if (typeof op !== "string" || !operationPattern.test(op)) throw new TypeError("Foreman operation must be a dotted operation name");
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new TypeError("Foreman operation args must be an object");
}

function validateResponse(value, id) {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.id !== id || typeof value.ok !== "boolean") {
    throw new Error("Foreman mailbox response is invalid");
  }
  if (value.ok && !("result" in value)) throw new Error("Foreman mailbox success response has no result");
  if (!value.ok && (!value.error || typeof value.error !== "object" || typeof value.error.code !== "string")) {
    throw new Error("Foreman mailbox failure response has no error");
  }
  return value;
}

export async function request(op, args = {}, options = {}) {
  validateArguments(op, args);
  const root = mailboxRoot();
  const id = options.id ?? requestId();
  if (!requestIdPattern.test(id)) throw new TypeError("Foreman request id must be r- followed by 32 lowercase hex characters");
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  const pollIntervalMs = options.pollIntervalMs ?? defaultPollIntervalMs;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || !Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
    throw new TypeError("Foreman mailbox timeout and poll interval must be positive");
  }

  const requests = join(root, "requests");
  const responses = join(root, "responses");
  await mkdir(requests, { recursive: true });
  const filename = `${id}.json`;
  const temporary = join(requests, `${filename}.${randomUUID()}.part`);
  await writeFile(temporary, `${JSON.stringify({ id, op, args })}\n`, { encoding: "utf8", flag: "wx" });
  await rename(temporary, join(requests, filename));

  const responsePath = join(responses, filename);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = JSON.parse(await readFile(responsePath, "utf8"));
      return validateResponse(value, id);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, Math.max(1, deadline - Date.now()))));
  }
  throw new Error(`Foreman mailbox response timed out for ${op}`);
}

if (process.argv[1] && /foreman-mailbox(?:-client)?\.mjs$/u.test(process.argv[1].replaceAll("\\\\", "/"))) {
  const [op, encodedArgs = "{}"] = process.argv.slice(2);
  try {
    const result = await request(op, JSON.parse(encodedArgs));
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
