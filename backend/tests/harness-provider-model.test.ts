import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harnessProcessCommand, spawnOfficialProcess, supportsContainerMounts } from "../src/harness";
import { stageZCodeProfile } from "../src/zcode-harness";

const key = "synthetic-provider-test-key";
const model = "upstream/new-model-v45";
const containerImage = "localhost/test@sha256:" + "a".repeat(64);

test("isolates ZCode provider models for native and container ACP", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-zcode-test-"));
  try {
    const catalog = join(root, "config", "provider");
    mkdirSync(catalog, { recursive: true });
    writeFileSync(join(catalog, "zcode-builtin.json"), "{}");
    const env = { MAO_ZCODE_BASE_URL: "https://provider.invalid", OPENAI_API_KEY: key };
    for (const container of [true, false]) {
      const profile = stageZCodeProfile(model, container ? env : { ...env, ZCODE_BIN: join(root, "glm", "zcode.cjs") }, root, container);
      const target = profile.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE;
      const file = profile.zcodeProviderFile ?? target;
      try {
        const config = JSON.parse(readFileSync(file, "utf8")).config;
        expect(config.defaultModelSelection).toEqual({ providerId: "mao", modelId: model });
        expect(config.providerConfigRules.providerRules[0].config).toMatchObject({
          access: { apiKey: key }, personalModelIds: [model], api: { baseUrl: "https://provider.invalid/v1" },
        });
        expect(config.modelConfigRules.manualProviderModelRules[0].modelId).toBe(model);
        expect(profile.redactions).toContain(key);
        expect(JSON.stringify(profile.env)).not.toContain(key);
        if (container) {
          expect(target).toBe("/tmp/.zcode/v2/provider_config.json");
          expect(profile.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE).toBe("/opt/mao-harness/config/provider/zcode-builtin.json");
          expect(JSON.stringify(profile.env)).not.toContain(root);
          expect(existsSync(join(root, "harness"))).toBe(false);
        } else {
          expect(target).toBe(join(profile.env.ZCODE_HOME, "v2", "provider_config.json"));
          expect(profile.env.ZCODE_HOME).toBe(join(profile.env.ZCODE_DATA_BASE_DIR, ".zcode"));
          expect(profile.zcodeProviderFile).toBeUndefined();
        }
      } finally { profile.cleanup(); }
      expect(existsSync(file)).toBe(false);
    }
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
});

test("stages the requested Antigravity model in a private ACP home", { timeout: 15_000 }, async () => {
  const inspect = `const home = process.env.HOME;
    const settings = await Bun.file(home + "/.gemini/antigravity-cli/settings.json").json();
    console.log(JSON.stringify({ home, settings, override: process.env.MAO_ANTIGRAVITY_MODEL }));`;
  const child = await spawnOfficialProcess(["agy", "acp"], {
    cwd: tmpdir(), stdout: "pipe", localLaunch: [process.execPath, "--no-env-file", "-e", inspect],
    env: { GOOGLE_GEMINI_BASE_URL: "https://provider.invalid", GEMINI_API_KEY: key, MAO_ANTIGRAVITY_MODEL: model },
  });
  try {
    const result = JSON.parse(await new Response(child.stdout).text());
    expect(result.settings).toEqual({ modelProvider: "gemini", model });
    expect(result.override).toBeUndefined();
    expect(child.stderrRedactions).toContain(key);
    expect(await child.exited).toBe(0);
    expect(existsSync(result.home)).toBe(false);
  } finally { await child.kill(); }
});

test("mounts provider files under the effective Harness home without exposing credentials", () => {
  const profile = stageZCodeProfile(model, { MAO_ZCODE_BASE_URL: "https://provider.invalid", OPENAI_API_KEY: key }, tmpdir(), true);
  const root = mkdtempSync(join(realpathSync(tmpdir()), "mao-agy-test-"));
  try {
    const settings = join(root, "settings.json");
    writeFileSync(settings, JSON.stringify({ modelProvider: "gemini", model }));
    const launch = () => harnessProcessCommand(["zcode-acp-server"], {
      containerImage, env: profile.env, zcodeProviderFile: profile.zcodeProviderFile,
    });
    if (!supportsContainerMounts()) {
      expect(launch).toThrow("ZCode settings");
      return;
    }
    const zcode = launch();
    expect(zcode.command).toContain(`type=bind,source=${profile.zcodeProviderFile},target=${profile.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE},readonly`);
    expect(zcode.command).toContain("/tmp/.zcode/v2:rw,nosuid,nodev,mode=1777");
    expect(JSON.stringify(zcode)).not.toContain(key);
    expect(() => harnessProcessCommand(["zcode-acp-server"], { containerImage, env: {}, zcodeProviderFile: root })).toThrow("ZCode settings");
    for (const trustedForeman of [true, false]) {
      const { command } = harnessProcessCommand(["agy", "acp"], {
        containerImage, env: { GEMINI_API_KEY: key }, trustedForeman, antigravitySettingsFile: settings,
        foremanHome: trustedForeman ? root : undefined,
      });
      const home = trustedForeman ? "/root" : "/tmp";
      const target = home + "/.gemini/antigravity-cli";
      expect(command).toContain("HOME=" + home);
      expect(command).toContain(`type=bind,source=${settings},target=${target}/settings.json,readonly`);
      if (!trustedForeman) expect(command).toContain(target + ":rw,nosuid,nodev,mode=1777");
      expect(command.join(" ")).not.toContain(key);
    }
  } finally {
    profile.cleanup();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
