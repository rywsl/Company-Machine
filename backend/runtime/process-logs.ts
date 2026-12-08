import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";

export type LogPaths = { stdout: string; stderr: string };
export type LoggedProcess = { exited: Promise<number>; kill(signal?: number): void };

export function spawnLoggedProcess(argv: string[], logs: LogPaths, options: { cwd?: string; env?: Record<string, string>; stdin?: Uint8Array } = {}): LoggedProcess {
  const bun = Bun as unknown as { spawn(argv: string[], options: Record<string, unknown>): LoggedProcess };
  mkdirSync(dirname(logs.stdout), { recursive: true });
  mkdirSync(dirname(logs.stderr), { recursive: true });
  const stdout = openSync(logs.stdout, "w");
  try {
    const stderr = openSync(logs.stderr, "w");
    try {
      const { stdin, ...spawnOptions } = options;
      const child = bun.spawn(argv, { ...spawnOptions, ...(stdin ? { stdin: "pipe" } : {}), stdout, stderr });
      if (stdin && (child as any).stdin) {
        void (child as any).stdin.write(stdin).then(() => (child as any).stdin.end());
      }
      return child;
    } finally {
      closeSync(stderr);
    }
  } finally {
    closeSync(stdout);
  }
}
