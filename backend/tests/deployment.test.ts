import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("production service runtime selection", () => {
  test("leaves Podman and Kiri readiness to the Bun control plane", () => {
    const unit = readFileSync(resolve(import.meta.dir, "../../deploy/mao-control-plane.service"), "utf8");
    expect(unit).toContain("EnvironmentFile=-%h/.config/mao/control-plane.env");
    expect(unit).not.toContain("podman.socket");
    expect(unit).not.toContain("Environment=MAO_CONTAINER_RUNTIME=podman");
    expect(unit).not.toContain("ExecStartPre=/usr/bin/podman");
    expect(unit).toContain("ExecStart=/usr/bin/env bun run backend/src/index.ts");
  });

  test("builds the production image with Bun's frozen lockfile", () => {
    const containerfile = readFileSync(resolve(import.meta.dir, "../../deploy/mao-control-plane.Containerfile"), "utf8");
    expect(containerfile).toContain("COPY package.json bun.lock ./");
    expect(containerfile).toContain("RUN bun install --frozen-lockfile");
    expect(containerfile).toContain("RUN bun --bun run --cwd frontend build");
    expect(containerfile).not.toContain("pnpm");
    expect(existsSync(resolve(import.meta.dir, "../../bun.lock"))).toBe(true);
    const ignore = readFileSync(resolve(import.meta.dir, "../../.containerignore"), "utf8");
    expect(ignore).toContain(".factory");
    expect(ignore).toContain("node_modules");
  });

  test("builds managed Foreman images with a practical repository toolchain", () => {
    const containerfile = readFileSync(resolve(import.meta.dir, "../../deploy/mao-foreman.Containerfile"), "utf8");
    expect(containerfile).toContain("bun /opt/mao-installer/container-launchers.mjs");
    expect(containerfile).toContain('test -z "$(command -v node)"');
    expect(containerfile).not.toContain("node_modules/node-linux-");
    for (const tool of ["git", "git-lfs", "curl", "jq", "openssh-client", "python3", "make", "g++", "rsync"]) {
      expect(containerfile).toContain(tool);
    }
  });
});
