import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { harnessBunCommand, harnessBunFlags } from "./harness-local";

export const zcodeNativeRequirement = "ZCode's packaged profile requires the native official CLI";

function regularFile(path: string): boolean {
  return isAbsolute(path) && lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

export function zcodeCliPrefix(): string[] | undefined {
  const entry = process.env.MAO_ZCODE_CLI_ENTRY;
  if (!entry) return undefined;
  if (basename(entry).toLowerCase() !== "zcode.cjs" || !regularFile(entry)) throw new Error("MAO_ZCODE_CLI_ENTRY must name the official ZCode zcode.cjs file");
  return harnessBunCommand(entry);
}

/** The ACP bridge probes its app-server runtime separately. Its executable
 * option accepts one path, so the preload must also reach that child. */
export function zcodeBackendEnv() {
  const shim = readFileSync(resolve(import.meta.dir, "../../deploy/harness/zcode-bun.mjs")).toString("base64");
  return {
    ZCODE_NODE: process.execPath,
    ZCODE_KEEP_HAPPY_EYEBALLS: "1",
    BUN_OPTIONS: harnessBunFlags.join(" ") + " --preload=data:text/javascript;base64," + shim,
  };
}

const containerBase = "/tmp";
export const zcodeContainerProviderFile = containerBase + "/.zcode/v2/provider_config.json";

export function stageZCodeProfile(model: string, env: Record<string, string>, defaultRoot: string, container = false) {
  const endpoint = env.MAO_ZCODE_BASE_URL;
  const key = env.OPENAI_API_KEY;
  if (!endpoint || !key || !model) throw new Error("ZCode requires a Base URL, model, and OpenAI-compatible API key");
  const entry = env.ZCODE_BIN ?? process.env.MAO_ZCODE_CLI_ENTRY;
  const catalog = container ? "/opt/mao-harness/config/provider/zcode-builtin.json"
    : process.env.MAO_ZCODE_BUILTIN_PROVIDER_FILE ?? (entry && join(dirname(entry), "..", "config", "provider", "zcode-builtin.json"));
  if (!catalog || (!container && !regularFile(catalog))) throw new Error("ZCode requires the official zcode-builtin.json provider catalog");
  const baseUrl = new URL(endpoint);
  if (baseUrl.pathname === "/") baseUrl.pathname = "/v1";
  const sessions = container ? containerBase + "/.zcode/sessions" : resolve(defaultRoot, "harness", "zcode", "sessions");
  if (!container) mkdirSync(sessions, { recursive: true, mode: 0o700 });
  const configRoot = mkdtempSync(join(realpathSync(tmpdir()), "mao-zcode-config-"));
  const cleanup = () => rmSync(configRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  // The ACP bridge recomputes the personal provider path from ZCODE_HOME
  // when it locates a bundled catalog. Keep both sides on the same tree.
  const home = join(configRoot, ".zcode");
  const providerFile = join(home, "v2", "provider_config.json");
  const providerId = "mao";
  try {
    mkdirSync(dirname(providerFile), { recursive: true, mode: 0o700 });
    writeFileSync(providerFile, JSON.stringify({
      schemaVersion: 1,
      config: {
        defaultModelSelection: { providerId, modelId: model },
        providerConfigRules: { providerRules: [{
          providerId, providerName: "MAO", enabled: true,
          config: {
            group: "standard-personal", access: { type: "api-key", apiKey: key },
            api: { type: "openai-chat-completions", baseUrl: baseUrl.toString().replace(/\/$/, "") },
            personalModelIds: [model],
          },
        }] },
        modelConfigRules: { providerModelRules: [], manualProviderModelRules: [{
          providerId, modelId: model,
          config: { enabled: true, properties: {
            contextWindow: 128000, supportsJsonSchemaOutput: false, supportsNativeWebSearch: false,
            supportsMidConversationSystem: false, inputFormat: { supportsImage: false, supportsVideo: false, supportsPdf: false },
          }, optionSpecs: { reasoningLevel: { values: ["disabled"], map: "{}" }, maxOutputTokens: { max: 16384 } } },
        }] },
      },
    }), { encoding: "utf8", mode: container ? 0o644 : 0o600 });
  } catch (error) {
    cleanup();
    throw error;
  }
  return {
    env: {
      ZCODE_HOME: container ? containerBase + "/.zcode" : home,
      ZCODE_DATA_BASE_DIR: container ? containerBase : configRoot,
      ZCODE_STORAGE_DIR: sessions, ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: catalog,
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: container ? zcodeContainerProviderFile : providerFile,
    },
    ...(container ? { zcodeProviderFile: providerFile } : {}),
    redactions: [key], cleanup,
  };
}
