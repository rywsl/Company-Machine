import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { HarnessDefinition } from "./harness";
import { getActivePlatformSettings } from "./platform-settings";
import { deepSeekRuntimeModules } from "../../deploy/harness/native-release";

const script = /\.[cm]?[jt]s$/i;

function file(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

/** Windows CreateProcess can report ENOENT for a real program past MAX_PATH. */
export function windowsProcessPath(path: string) {
  if (process.platform !== "win32" || path.length < 260 || !/\.exe$/i.test(path) || !isAbsolute(path)) return path;
  const absolute = resolve(path);
  if (absolute.startsWith("\\\\?\\")) return absolute;
  return absolute.startsWith("\\\\") ? "\\\\?\\UNC\\" + absolute.slice(2) : "\\\\?\\" + absolute;
}

/** An app started from the desktop can have a shorter PATH than a login shell. */
export function findHostExecutable(name: string): string | undefined {
  // Explicit script paths need no executable permission when passed to Bun.
  if (isAbsolute(name) && script.test(name) && file(name)) return name;
  const command = Bun.which(name);
  if (command) return command;
  if (isAbsolute(name) || /[\\/]/.test(name)) return;
  const home = process.env.USERPROFILE || process.env.HOME;
  const directories = [
    ...(home ? [join(home, ".local", "bin"), join(home, ".bun", "bin"), join(home, ".npm-global", "bin")] : []),
    ...(process.platform === "win32" ? (process.env.APPDATA ? [join(process.env.APPDATA, "npm")] : [])
      : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]),
  ];
  for (const directory of directories) {
    const executable = Bun.which(join(directory, name));
    if (executable) return executable;
  }
}

export function windowsClaudeExecutable(launcher: string | null): string | undefined {
  if (!launcher) return;
  if (/\.exe$/i.test(launcher)) return launcher;
  if (basename(launcher).toLowerCase() !== "claude.cmd") return;
  const pkg = windowsNpmPackage(launcher, "@anthropic-ai/claude-code");
  const executable = join(pkg, "bin", "claude.exe");
  return file(executable) ? executable : undefined;
}

function windowsNpmPackage(launcher: string, name: string) {
  const directory = dirname(launcher);
  return join(directory, basename(directory) === ".bin" ? ".." : "node_modules", name);
}

function claudeBinding(launcher: string) {
  const native = windowsClaudeExecutable(launcher);
  if (native) return native;
  if (/\.cmd$/i.test(launcher)) {
    // Claude Agent SDK treats a .cmd path as a native executable and fails
    // to spawn it. Its JS entry is started by the adapter's Bun runtime.
    const entry = join(windowsNpmPackage(launcher, "@anthropic-ai/claude-code"), "cli.js");
    if (file(entry)) return entry;
  }
  const entry = realpathSync(launcher);
  return script.test(entry) ? entry : launcher;
}

/** Never inherit a project's .env or bunfig preload in an agent process. */
export const harnessBunFlags = ["--no-env-file", "--no-install", process.platform === "win32" ? "--config=NUL" : "--config=/dev/null"];

// dsh-acp accepts a runtime root, a package directory or a CLI executable.
// Its own compatibility check still decides whether that runtime is supported.
function deepSeekModules(entry: string, env: Record<string, string>, args: string[], cwd?: string) {
  const flag = args.findIndex(arg => arg === "--dsh-path" || arg.startsWith("--dsh-path="));
  const path = flag < 0 ? env.DSH_ACP_HOST || env.DSH_PATH : args[flag] === "--dsh-path" ? args[flag + 1] : args[flag].slice(11);
  if (path && path !== "bundled") {
    const target = cwd ? resolve(cwd, path) : path;
    if (!isAbsolute(target) || !statSync(target, { throwIfNoEntry: false })) return;
    const base = realpathSync(target);
    for (let dir = base; ; dir = dirname(dir)) {
      const modules = basename(dir) === "node_modules" ? dir : join(dir, "node_modules");
      if (file(join(modules, "@deepseek-ai/dsh/package.json"))) return modules;
      if (dir === dirname(dir)) break;
    }
    const modules = join(base, "lib/node_modules");
    if (file(join(modules, "@deepseek-ai/dsh/package.json"))) return modules;
    return;
  }
  const home = env.HOME || env.USERPROFILE || process.env.HOME || process.env.USERPROFILE;
  const base = (process.platform === "win32" && (env.LOCALAPPDATA || process.env.LOCALAPPDATA))
    || env.XDG_CACHE_HOME || process.env.XDG_CACHE_HOME || (home && join(home, ".cache"));
  const cache = env.DSH_ACP_CACHE_DIR || (base && join(base, "dsh-acp"));
  return cache && deepSeekRuntimeModules(entry, cache);
}

export function harnessBunCommand(entry: string, env: Record<string, string> = {}, args: string[] = [], cwd?: string) {
  const preload = /[\\/]@openma[\\/]deepseek-harness-acp[\\/]dist[\\/]bin\.js$/i.test(entry) ? "deepseek-bun.mjs"
    : basename(entry).toLowerCase() === "zcode.cjs" ? "zcode-bun.mjs" : undefined;
  if (preload === "deepseek-bun.mjs") {
    // Bun resolves NODE_PATH at startup, before the adapter's resolver runs.
    const modules = deepSeekModules(entry, env, args, cwd);
    if (modules) env.NODE_PATH = modules;
  }
  return [process.execPath, ...harnessBunFlags, ...(preload ? ["--preload", resolve(import.meta.dir, "../../deploy/harness", preload)] : []), entry];
}

/** Resolve only the known, argument-preserving npm and Pi launcher forms.
 * Arbitrary user wrappers may set environment or pass flags of their own. */
function shimScript(launcher: string, source: string) {
  const npm = /"%_prog%"\s+"%dp0%[\\/]((?:\.\.|node_modules)[\\/][^"%\r\n]+)"\s+%\*\s*$/im.exec(source);
  if (npm && /set\s+"_prog=node"/i.test(source)) {
    const entry = resolve(dirname(launcher), npm[1]);
    if (script.test(entry) && file(entry)) return entry;
  }
  if (/^pi(?:\.cmd)?$/i.test(basename(launcher)) &&
    /(?:"%node%" "%~dp0pi-launcher\.js" %\*|exec "\$node" "\$basedir\/pi-launcher\.js" "\$@")/i.test(source)) {
    const entry = join(dirname(launcher), "pi-launcher.js");
    if (file(entry)) return entry;
  }
}

export async function localHarnessCommand(command: string[], env: Record<string, string>, cwd?: string): Promise<string[]> {
  const launcher = findHostExecutable(command[0]);
  if (!launcher || /\.exe$/i.test(launcher)) return command;
  const args = command.slice(1);
  const entry = realpathSync(launcher);
  if (script.test(entry)) return [...harnessBunCommand(entry, env, args, cwd), ...args];
  if (process.platform === "win32" && /\.cmd$/i.test(launcher)) {
    const native = windowsClaudeExecutable(launcher);
    if (native) return [windowsProcessPath(native), ...args];
    if (basename(launcher).toLowerCase() === "dsh.cmd") {
      // The user-installed desktop app owns its Electron runtime and ASAR.
      const directory = dirname(launcher);
      const executable = resolve(directory, "../../../../DeepSeek Harness.exe");
      const archive = resolve(directory, "../../../app.asar");
      if (file(executable) && file(archive)) {
        env.ELECTRON_RUN_AS_NODE = "1";
        return [executable, "--expose-internals", join(archive, "dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"), ...args];
      }
    }
  }
  let source: string;
  try { source = await Bun.file(entry).slice(0, 4096).text(); }
  catch { return command; } // An execute-only native program can still be launched.
  const js = /^#!\s*(?:\S*\/env\s+(?:-S\s+)?|\S*\/)?(?:node|bun)\s*(?:\r?\n|$)/.test(source)
    ? entry : shimScript(entry, source);
  return js ? [...harnessBunCommand(js, env, args, cwd), ...args] : command;
}

/** Resolve npm's native binary, including installations without Node on the service PATH. */
export function nativeCodexExecutable(launcher: string): string {
  if (/\.exe$/i.test(launcher)) return launcher;
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const platform = process.platform === "win32" ? "pc-windows-msvc" : process.platform === "darwin" ? "apple-darwin" : "unknown-linux-musl";
  const location = realpathSync(launcher);
  const pkg = /\.cmd$/i.test(location)
    ? windowsNpmPackage(location, "@openai/codex") : resolve(dirname(location), "..");
  if (!file(join(pkg, "bin", "codex.js"))) return launcher;
  const native = "codex-" + process.platform + "-" + process.arch;
  for (const directory of [join(pkg, "node_modules", "@openai", native), join(dirname(pkg), native), pkg]) {
    for (const bin of ["bin", "codex"]) {
      const executable = join(directory, "vendor", arch + "-" + platform, bin, process.platform === "win32" ? "codex.exe" : "codex");
      if (file(executable)) return executable;
    }
  }
  return launcher;
}

function piPackage(launcher: string) {
  const location = realpathSync(launcher);
  const directory = dirname(location);
  const candidates = [
    join(directory, "node_modules", "@earendil-works", "pi-coding-agent"),
    resolve(directory, "../.."), resolve(directory, ".."),
  ];
  const install = resolve(directory, "..", "install");
  const pointer = join(install, "current-version");
  if (file(pointer)) {
    const version = readFileSync(pointer, "utf8").trim();
    if (/^[a-zA-Z0-9][a-zA-Z0-9+._-]*$/.test(version)) {
      candidates.push(join(install, "releases", version, "node_modules", "@earendil-works", "pi-coding-agent"));
    }
  }
  return candidates.find(root => basename(root) === "pi-coding-agent" && file(join(root, "package.json")));
}

export function hostHarness(definition: HarnessDefinition) {
  const override = getActivePlatformSettings().acp.overrides[definition.id];
  const first = (names: readonly string[]) => {
    for (const name of names) {
      const path = findHostExecutable(name);
      if (path) return path;
    }
  };
  const explicit = override?.executable || (definition.id === "codex" ? process.env.CODEX_PATH
    : definition.id === "claude-code" ? process.env.CLAUDE_CODE_EXECUTABLE
    : definition.id === "zcode" ? process.env.MAO_ZCODE_CLI_ENTRY : undefined);
  const cli = explicit
    ? definition.id === "zcode" && isAbsolute(explicit) && file(explicit) ? explicit : findHostExecutable(explicit)
    : first([definition.executable, ...(definition.aliases ?? [])]);
  const adapter = override?.acpExecutable ? findHostExecutable(override.acpExecutable)
    : definition.acpExecutable ? first([definition.acpExecutable, ...(definition.acpAliases ?? [])]) : cli;
  const bindings: Record<string, string> = {};
  if (cli) {
    if (definition.id === "codex") bindings.CODEX_PATH = windowsProcessPath(nativeCodexExecutable(cli));
    if (definition.id === "claude-code") bindings.CLAUDE_CODE_EXECUTABLE = windowsProcessPath(claudeBinding(cli));
    if (definition.id === "zcode") bindings.ZCODE_BIN = cli;
    if (definition.id === "pi") {
      const directory = piPackage(cli);
      if (directory) bindings.PI_ACP_PI_PACKAGE_DIR = directory;
    }
  }
  return { cli, adapter, bindings, explicit, customAdapter: override?.acpExecutable };
}

export function managedWindowsExecutable(root: string, runtime: string) {
  if (process.platform !== "win32") return;
  if (runtime === "codex") {
    const entry = join(root, "node_modules", "@openai", "codex", "bin", "codex.js");
    const path = nativeCodexExecutable(entry);
    if (path !== entry && path.length >= 260) return windowsProcessPath(path);
  }
  if (runtime === "claude-code") {
    const path = join(root, "node_modules", "@anthropic-ai", "claude-agent-sdk-win32-" + process.arch, "claude.exe");
    if (path.length >= 260 && file(path)) return windowsProcessPath(path);
  }
}
