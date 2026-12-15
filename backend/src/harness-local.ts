import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { HarnessDefinition } from "./harness";
import { getActivePlatformSettings } from "./platform-settings";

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
    // to spawn it. Its JS entry is started by the adapter's Node runtime.
    const entry = join(windowsNpmPackage(launcher, "@anthropic-ai/claude-code"), "cli.js");
    if (file(entry)) return entry;
  }
  return launcher;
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
