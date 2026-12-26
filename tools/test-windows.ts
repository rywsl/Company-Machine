import { join } from "node:path";

type TestProcessOptions = { windowsHide?: boolean; [key: string]: unknown };
type TestCommand = string[] | { cmd: string[]; windowsHide?: boolean; [key: string]: unknown };

const testWindowGuardPath = join(import.meta.dir, "test-windows.ts");

function isBunExecutable(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = value.replaceAll("\\", "/").toLowerCase();
  return normalized === process.execPath.replaceAll("\\", "/").toLowerCase()
    || normalized.endsWith("/bun") || normalized.endsWith("/bun.exe");
}

function shouldPreloadChildGuard(argv: string[]): boolean {
  // Inline evaluators are also used by the local supervisor as a control
  // process. They already set windowsHide themselves, and adding a preload
  // here changes their startup timing and can make short-lived jobs miss
  // their deadline.
  if (argv.includes("-e") || argv.includes("--eval")) return false;
  const command = argv.slice(1).find((value) => !value.startsWith("-"));
  // Bun's package-management and build commands have their own argument
  // parser. A preload placed before these commands is treated as a script
  // argument and makes the command fail before it starts.
  if (["install", "add", "remove", "update", "upgrade", "build", "x", "pm", "create", "init", "link", "unlink"].includes(command ?? "")) {
    return false;
  }
  return true;
}

/**
 * Test helpers frequently start another Bun process. That child does not
 * inherit this module's monkey patch unless we explicitly preload it. Keep
 * the guard in the child so nested worker launches cannot flash a console
 * window and then disappear before the parent test observes them.
 */
function withChildWindowGuard(command: TestCommand): TestCommand {
  const argv = Array.isArray(command) ? command : command.cmd;
  if (!isBunExecutable(argv[0])) return command;
  if (!shouldPreloadChildGuard(argv)) return command;
  if (argv.some((value) => value === testWindowGuardPath)) return command;
  const guarded = [argv[0]!, "--preload", testWindowGuardPath, ...argv.slice(1)];
  return Array.isArray(command) ? guarded : { ...command, cmd: guarded };
}

function hideUnlessVisibleFixture(command: TestCommand, platform = process.platform): boolean {
  // Native fixtures may create their own top-level GUI window, but their
  // console host is still test infrastructure and must remain hidden.
  return platform === "win32";
}

function withHiddenConsole(options: TestProcessOptions | undefined, platform = process.platform): TestProcessOptions | undefined {
  return platform === "win32" ? { ...options, windowsHide: true } : options;
}

function rejectVisibleConsole(options: TestProcessOptions | undefined, platform = process.platform): void {
  if (platform === "win32" && options?.windowsHide === false) {
    throw new Error("Windows test processes must set windowsHide=true");
  }
}

function unhiddenChildProcessCalls(source: string): string[] {
  const imports = /import\s*\{([^}]+)\}\s*from\s*["'](?:node:)?child_process["']/g;
  const violations: string[] = [];
  const namedImports = new Set<number>();
  for (const imported of source.matchAll(imports)) {
    namedImports.add(imported.index!);
    const bindings = imported[1]!.split(",").map(value => value.trim()).filter(Boolean);
    for (const binding of bindings) {
      const parts = binding.split(/\s+as\s+/);
      const local = parts.at(-1)!.replace(/^type\s+/, "");
      if (!/^(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)$/.test(parts[0]!.replace(/^type\s+/, ""))) continue;
      const calls = new RegExp(`(?<![\\w$.])${local}\\s*\\(`, "g");
      for (const call of source.matchAll(calls)) {
        const start = call.index!;
        const end = source.indexOf(";", start);
        const statement = source.slice(start, end < 0 ? Math.min(source.length, start + 2000) : end);
        if (!/windowsHide\s*:\s*true/.test(statement)) violations.push(`${local} call at offset ${start}`);
      }
    }
  }
  const directModuleAccess = /\b(?:import\s*(?:\(\s*["'](?:node:)?child_process["']\s*\)|[^;\n]{0,160}?["'](?:node:)?child_process["'])|require\s*\(\s*["'](?:node:)?child_process["']\s*\))/g;
  for (const access of source.matchAll(directModuleAccess)) {
    if (!namedImports.has(access.index!)) violations.push(`unsupported child_process access at offset ${access.index}`);
  }
  return violations;
}

/** CrossDesk fixtures are native GUI targets. Their console host must never be
 * left visible by an acceptance test. Keep this check narrow so ordinary
 * headless subprocesses can continue to use inherited stdio where needed. */
function unhiddenCrossDeskFixtureCalls(source: string): string[] {
  const violations: string[] = [];
  // A fixture path is often assigned to a local variable before spawning it.
  // Track those bindings so an indirect CrossDesk launch cannot bypass the
  // explicit windowsHide check while unrelated headless helpers stay valid.
  const fixtureBindings = new Set<string>();
  for (const match of source.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*process\.env\.MAO_CROSSDESK_TEST_(?:WINDOW|HOST)\b/g)) {
    fixtureBindings.add(match[1]!);
  }
  if (!/MAO_CROSSDESK_TEST_(?:WINDOW|HOST)\b/.test(source)) return violations;
  for (const match of source.matchAll(/\bBun\.spawn(?:Sync)?\s*\(/g)) {
    const start = match.index!;
    const end = source.indexOf(";", start);
    const statement = source.slice(start, end < 0 ? Math.min(source.length, start + 4000) : end);
    const directFixture = /MAO_CROSSDESK_TEST_(?:WINDOW|HOST)\b/.test(statement);
    const indirectFixture = [...fixtureBindings].some(binding => new RegExp(`\\b${binding.replace(/[.*+?^${}()|[\\]\\]/g, "\\\\$&")}\\b`).test(statement));
    if ((directFixture || indirectFixture) && !/\bwindowsHide\s*:\s*true\b/.test(statement)) {
      violations.push(`CrossDesk fixture call at offset ${start}`);
    }
  }
  return violations;
}

const spawn = Bun.spawn.bind(Bun) as (...args: unknown[]) => ReturnType<typeof Bun.spawn>;
Bun.spawn = ((command: TestCommand, options?: TestProcessOptions) => {
  const guardedCommand = withChildWindowGuard(command);
  if (!hideUnlessVisibleFixture(command)) return spawn(guardedCommand, options);
  rejectVisibleConsole(Array.isArray(command) ? options : command, "win32");
  if (Array.isArray(guardedCommand)) return spawn(guardedCommand, withHiddenConsole(options));
  return spawn({ ...guardedCommand, windowsHide: true });
}) as typeof Bun.spawn;

const spawnSync = Bun.spawnSync.bind(Bun) as (...args: unknown[]) => ReturnType<typeof Bun.spawnSync>;
Bun.spawnSync = ((command: TestCommand, options?: TestProcessOptions) => {
  const guardedCommand = withChildWindowGuard(command);
  if (!hideUnlessVisibleFixture(command)) return spawnSync(guardedCommand, options);
  rejectVisibleConsole(Array.isArray(command) ? options : command, "win32");
  if (Array.isArray(guardedCommand)) return spawnSync(guardedCommand, withHiddenConsole(options));
  return spawnSync({ ...guardedCommand, windowsHide: true });
}) as typeof Bun.spawnSync;

export const testProcessWindowPolicy = {
  hideUnlessVisibleFixture, withHiddenConsole, rejectVisibleConsole, unhiddenChildProcessCalls, unhiddenCrossDeskFixtureCalls,
  withChildWindowGuard,
};
