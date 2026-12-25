import { resolve } from "node:path";

type TestProcessOptions = { windowsHide?: boolean; [key: string]: unknown };
type TestCommand = string[] | { cmd: string[]; windowsHide?: boolean; [key: string]: unknown };

function commandOf(command: TestCommand): string[] | undefined {
  return Array.isArray(command) ? command : command.cmd;
}

function isVisibleDesktopFixture(command: TestCommand): boolean {
  if (process.platform !== "win32") return false;
  const expected = process.env.MAO_CROSSDESK_TEST_WINDOW;
  const executable = commandOf(command)?.[0];
  return Boolean(expected && executable && resolve(expected).toLowerCase() === resolve(executable).toLowerCase());
}

function hideUnlessVisibleFixture(command: TestCommand, options?: TestProcessOptions): boolean {
  const commandWindowsHide = Array.isArray(command) ? undefined : command.windowsHide;
  return process.platform === "win32"
    && options?.windowsHide === undefined
    && commandWindowsHide === undefined
    && !isVisibleDesktopFixture(command);
}

const spawn = Bun.spawn.bind(Bun) as (...args: unknown[]) => ReturnType<typeof Bun.spawn>;
Bun.spawn = ((command: TestCommand, options?: TestProcessOptions) => {
  if (!hideUnlessVisibleFixture(command, options)) return spawn(command, options);
  if (Array.isArray(command)) return spawn(command, { ...options, windowsHide: true });
  return spawn({ ...command, windowsHide: true });
}) as typeof Bun.spawn;

const spawnSync = Bun.spawnSync.bind(Bun) as (...args: unknown[]) => ReturnType<typeof Bun.spawnSync>;
Bun.spawnSync = ((command: TestCommand, options?: TestProcessOptions) => {
  if (!hideUnlessVisibleFixture(command, options)) return spawnSync(command, options);
  if (Array.isArray(command)) return spawnSync(command, { ...options, windowsHide: true });
  return spawnSync({ ...command, windowsHide: true });
}) as typeof Bun.spawnSync;

export const testProcessWindowPolicy = { hideUnlessVisibleFixture };
