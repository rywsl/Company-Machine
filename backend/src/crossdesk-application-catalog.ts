import { FactoryError } from "./legacy/errors";
import type { Action, Obj, Provider, Prompt, Resource } from "./capabilities/common";

/** Bounded application MCP catalog carried by the authenticated CrossDesk pipe. */
export type CrossDeskApplicationCall = (op: "application.catalog" | "application.call" | "application.resource.read" | "application.prompt.get", args: Record<string, unknown>) => Promise<Record<string, unknown>>;
export type CrossDeskApplicationCatalogEntry = {
  applicationId: string;
  generation: string;
  revision: string;
  tools: Array<{ name: string; description?: string; inputSchema: Obj; effect?: "read" | "write"; binding?: unknown }>;
  resources?: Resource[];
  prompts?: Prompt[];
};

const safeId = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(value);
const safeRevision = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\r\n]/.test(value);
const fail = (message: string) => { throw new FactoryError("CROSSDESK_APPLICATION_CATALOG_INVALID", message); };

function boundedArray<T>(value: unknown, label: string): T[] {
  if (!Array.isArray(value) || value.length > 256) fail(`CrossDesk 应用${label}无效`);
  return value as T[];
}

function resources(value: unknown): Resource[] {
  return boundedArray<Record<string, unknown>>(value, "资源目录").map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.uri !== "string"
      || item.uri.length < 1 || item.uri.length > 512 || /[\r\n]/.test(item.uri)) fail("CrossDesk 资源条目无效");
    return item as Resource;
  });
}

function prompts(value: unknown): Prompt[] {
  return boundedArray<Record<string, unknown>>(value, "提示词目录").map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item) || !safeId(item.name)) fail("CrossDesk 提示词条目无效");
    return item as Prompt;
  });
}

function catalogBody(value: Record<string, unknown>, requestedId: string): CrossDeskApplicationCatalogEntry {
  if (value.applicationId !== requestedId || !safeId(value.applicationId) || !safeRevision(value.generation) || !safeRevision(value.revision))
    fail("CrossDesk 应用目录身份无效");
  if (!Array.isArray(value.tools) || value.tools.length > 256) fail("CrossDesk 应用工具目录无效");
  const names = new Set<string>();
  const tools = (value.tools as unknown[]).map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("CrossDesk 应用工具条目无效");
    const item = raw as Record<string, unknown>;
    if (!safeId(item.name) || !item.inputSchema || typeof item.inputSchema !== "object" || Array.isArray(item.inputSchema))
      fail("CrossDesk 应用工具签名无效");
    if (names.has(item.name as string)) fail("CrossDesk 应用工具名称重复");
    names.add(item.name as string);
    if (item.effect !== undefined && item.effect !== "read" && item.effect !== "write") fail("CrossDesk 应用工具效果无效");
    return {
      name: item.name as string,
      description: typeof item.description === "string" ? item.description.slice(0, 500) : "",
      inputSchema: item.inputSchema as Obj,
      ...(item.effect !== undefined && { effect: item.effect as "read" | "write" }),
      ...(item.binding !== undefined && { binding: item.binding }),
    };
  });
  return {
    applicationId: requestedId,
    generation: value.generation as string,
    revision: value.revision as string,
    tools,
    resources: value.resources === undefined ? undefined : resources(value.resources),
    prompts: value.prompts === undefined ? undefined : prompts(value.prompts),
  };
}

export class CrossDeskApplicationCatalog {
  constructor(private readonly call: CrossDeskApplicationCall) {}

  async discover(applicationId: string): Promise<CrossDeskApplicationCatalogEntry> {
    if (!safeId(applicationId)) fail("CrossDesk 应用标识无效");
    const response = await this.call("application.catalog", { applicationId });
    if (response.ok === false) throw new FactoryError("CROSSDESK_APPLICATION_UNAVAILABLE", "CrossDesk 应用 MCP 不可用");
    return catalogBody(response, applicationId);
  }

  async provider(applicationId: string): Promise<Provider> {
    const catalog = await this.discover(applicationId);
    const actions: Action[] = catalog.tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      input: tool.inputSchema,
      binding: {
        ...(tool.binding && typeof tool.binding === "object" && !Array.isArray(tool.binding) ? tool.binding : {}),
        readOnly: tool.effect === "read",
      },
      invoke: async (input: Obj, requestId?: string, context?: { revision?: string; sourceGeneration?: string }) => {
        if (context?.revision !== undefined && context.revision !== catalog.revision)
          throw new FactoryError("STALE_REVISION", "CrossDesk 应用目录已更新");
        if (context?.sourceGeneration !== undefined && context.sourceGeneration !== catalog.generation)
          throw new FactoryError("CROSSDESK_APPLICATION_GENERATION_CHANGED", "CrossDesk 应用已重启");
        return this.callTool(applicationId, tool.name, input, catalog.revision, catalog.generation, requestId);
      },
    }));
    return {
      actions,
      resources: catalog.resources,
      prompts: catalog.prompts,
      ...(catalog.resources && {
        readResource: async (uri: string) => this.readResource(applicationId, uri, catalog.revision, catalog.generation),
      }),
      ...(catalog.prompts && {
        getPrompt: async (name: string, args: Obj = {}) => this.getPrompt(applicationId, name, args, catalog.revision, catalog.generation),
      }),
    };
  }

  async readResource(applicationId: string, uri: string, revision: string, generation: string) {
    if (!safeId(applicationId) || typeof uri !== "string" || uri.length < 1 || uri.length > 512 || /[\r\n]/.test(uri)
      || !safeRevision(revision) || !safeRevision(generation)) fail("CrossDesk 资源读取边界无效");
    const reply = await this.call("application.resource.read", {
      applicationId, uri, applicationRevision: revision, applicationGeneration: generation,
    });
    if (reply.ok === false) throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用资源读取失败");
    return reply.result ?? reply.data ?? reply;
  }

  async getPrompt(applicationId: string, name: string, args: Obj = {}, revision: string, generation: string) {
    if (!safeId(applicationId) || !safeId(name) || !args || typeof args !== "object" || Array.isArray(args)
      || !safeRevision(revision) || !safeRevision(generation)) fail("CrossDesk 提示词读取边界无效");
    const reply = await this.call("application.prompt.get", {
      applicationId, name, arguments: args, applicationRevision: revision, applicationGeneration: generation,
    });
    if (reply.ok === false) throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用提示词读取失败");
    return reply.result ?? reply.data ?? reply;
  }

  async callTool(applicationId: string, tool: string, input: Obj, revision: string, generation: string, requestId?: string) {
    if (!safeId(applicationId) || !safeId(tool) || !safeRevision(revision) || !safeRevision(generation))
      fail("CrossDesk 应用调用边界无效");
    const reply = await this.call("application.call", {
      applicationId, tool, input, applicationRevision: revision, applicationGeneration: generation,
      ...(requestId !== undefined && { requestId }),
    });
    if (reply.ok === false) throw new FactoryError("CROSSDESK_APPLICATION_CALL_FAILED", "CrossDesk 应用调用失败");
    return reply.result ?? reply.data ?? reply;
  }
}
