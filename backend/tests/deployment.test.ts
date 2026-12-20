import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { machineBaseImage } from "../runtime/machine-service-ports";

describe("production service runtime selection", () => {
  test("keeps Bun versions aligned across the workspace, CI and container builds", () => {
    const read = (path: string) => readFileSync(resolve(import.meta.dir, "../..", path), "utf8");
    const pin = JSON.parse(read("package.json")).packageManager;
    expect(pin).toMatch(/^bun@\d+\.\d+\.\d+$/);
    const version = pin.slice(4);
    expect(read(".github/workflows/local-runtime.yml")).toContain("bun-version: " + version);
    expect(read("deploy/mao-control-plane.Containerfile")).toContain("ARG BASE_IMAGE=oven/bun:" + version);
    expect(read("deploy/mao-foreman.Containerfile")).toContain("ARG BASE_IMAGE=" + machineBaseImage);
    expect(machineBaseImage).toMatch(/^docker\.io\/oven\/bun@sha256:[a-f0-9]{64}$/);
    const fixture = "oven/bun:" + version + "-alpine";
    expect(read("tools/build_test_images.ts")).toContain('const DEFAULT_BASE = "' + fixture + '"');
    for (const image of ["operator", "studio", "tool"]) {
      expect(read("tests/fixtures/images/" + image + "/Dockerfile")).toContain("ARG BASE=" + fixture);
    }
  });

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
