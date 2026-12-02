import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../src/legacy/foundation";
import { egressRelayName, launchEgressRelay } from "./egress-relay";
import { KiriProvider, buildKiriHarnessCommand, parseKiriServiceSocket, resolveKiriClient } from "./kiri";
import type { CommandResult, SandboxSpec } from "./podman";

function result(stdout = "", stderr = "", exitCode = 0): CommandResult {
  const encoder = new TextEncoder();
  return { exitCode, stdout: encoder.encode(stdout), stderr: encoder.encode(stderr) };
}

const spec: SandboxSpec = {
  name: "mao-kiri-1",
  image: `registry.example/worker@sha256:${"a".repeat(64)}`,
  mounts: [],
  network: "none",
};

test("starts the isolated relay, checks its upstream socket and removes failed starts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-relay-fixture-"));
  const socketPath = join(directory, "proxy.sock");
  writeFileSync(socketPath, "");
  const name = "mao-relay-fixture";
  const commands: string[][] = [];
  let closed = 0;
  try {
    await expect(launchEgressRelay({
      name, image: spec.image,
      plan: { station: "Station:relay-fixture@1", policy: "Policy:relay-fixture@1", network: "egress", allow: [], monitored: false, onUnlisted: "deny" },
      command: (...args) => ["fixture", ...args],
      run: async (argv) => {
        commands.push(argv);
        if (argv[1] === "run") return result("a".repeat(64));
        if (argv[1] === "exec") return result("", "relay unreachable", 1);
        return result();
      },
      startForwarder: async () => ({
        endpoint: { socketPath }, authorization: "unused", close: async () => { closed++; },
      }),
    })).rejects.toMatchObject({ code: "EGRESS_PROXY_UNAVAILABLE" });
    expect(commands[0].slice(1, 10)).toEqual(["run", "--name", egressRelayName(name), "--detach", "--pull=never", "--network", "none", "--init", "--user"]);
    expect(commands[0]).toContain("type=bind,source=" + socketPath + ",target=/run/mao-egress.sock,readonly");
    expect(commands[1].slice(1, 5)).toEqual(["exec", "a".repeat(64), "bun", "-e"]);
    expect(commands[2]).toEqual(["fixture", "rm", "-f", egressRelayName(name)]);
    expect(closed).toBe(1);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("retries relay removal without reopening the host forwarder", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-relay-retry-"));
  const socketPath = join(directory, "proxy.sock");
  writeFileSync(socketPath, "");
  const authorization = "Basic " + Buffer.from("mao:" + "b".repeat(64)).toString("base64");
  let removed = 0;
  let closed = 0;
  try {
    const relay = await launchEgressRelay({
      name: spec.name, image: spec.image,
      plan: { station: "Station:relay-fixture@1", policy: "Policy:relay-fixture@1", network: "egress", allow: [], monitored: false, onUnlisted: "deny" },
      command: (...args) => ["fixture", ...args],
      run: async (argv) => {
        if (argv[1] === "run") return result("a".repeat(64));
        if (argv[1] === "rm" && ++removed === 1) return result("", "engine unavailable", 1);
        return result();
      },
      startForwarder: async () => ({
        endpoint: { socketPath }, authorization, close: async () => { closed++; },
      }),
    });
    await expect(relay.close()).rejects.toMatchObject({ code: "EGRESS_PROXY_UNAVAILABLE" });
    await Promise.all([relay.close(), relay.close()]);
    expect(removed).toBe(2);
    expect(closed).toBe(1);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("joins only the verified relay namespace and passes the credential through process environment", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mao-relay-provider-"));
  const socketPath = join(directory, "proxy.sock");
  writeFileSync(socketPath, "");
  const token = "b".repeat(64);
  const id = "a".repeat(64);
  const authorization = "Basic " + Buffer.from("mao:" + token).toString("base64");
  const commands: Array<{ argv: string[]; env?: Record<string, string> }> = [];
  let closed = 0;
  const provider = new KiriProvider({
    platform: "linux", dockerExecutable: "docker-fixture", mode: "linux-socket", autoStart: false,
    relayImage: spec.image, egressNetwork: "legacy-egress",
    runner: async (argv, options) => {
      commands.push({ argv, env: options?.env });
      switch (argv[3]) {
        case "info": return result("Kiri");
        case "image": return result(JSON.stringify({ Id: "sha256:" + id, RepoDigests: [spec.image] }));
        case "run": return result(id);
        default: return result();
      }
    },
    startForwarder: async () => ({ endpoint: { socketPath }, authorization, close: async () => { closed++; } }),
  });
  try {
    const sandbox = await provider.open({
      ...spec, network: "egress",
      egressPlan: { station: "Station:relay-fixture@1", policy: "Policy:relay-fixture@1", network: "egress", allow: [], monitored: false, onUnlisted: "deny" },
    });
    try {
      await sandbox.exec(["fixture-command"], {
        timeoutMs: 100, stdout: join(directory, "stdout"), stderr: join(directory, "stderr"), env: { HTTPS_PROXY: "ignored" },
      });
      const workload = commands.find(({ argv }) => argv[3] === "run" && argv.includes(spec.name))?.argv ?? [];
      expect(workload[workload.indexOf("--network") + 1]).toBe("container:" + id);
      const execution = commands.find(({ argv }) => argv.includes("fixture-command"));
      expect(execution?.argv).toContain("HTTPS_PROXY");
      expect(execution?.env?.HTTPS_PROXY).toBe("http://mao:" + token + "@127.0.0.1:18080");
      expect(commands.some(({ argv }) => argv.some((arg) => arg.includes(token) || arg === "legacy-egress"))).toBe(false);
    } finally { await Promise.all([sandbox.close(), sandbox.close()]); }
    expect(closed).toBe(1);
    expect(commands.at(-1)?.argv.slice(3)).toEqual(["rm", "-f", egressRelayName(spec.name)]);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

describe("KiriProvider", () => {
  test("parses the official Linux service socket without mistaking a WSL unit for native Kiri", () => {
    expect(parseKiriServiceSocket("[Service]\nEnvironment=KIRI_SOCKET=/run/kiri/docker.sock\n")).toBe("/run/kiri/docker.sock");
    expect(parseKiriServiceSocket("[Service]\nEnvironment=HOME=/var/lib/kiri-daemon\n")).toBeUndefined();
    expect(parseKiriServiceSocket("Environment=KIRI_SOCKET=relative.sock\n")).toBeUndefined();
  });

  test("defaults to the packaged service socket on Linux", () => {
    const keys = ["MAO_KIRI_MODE", "MAO_KIRI_SOCKET", "KIRI_SOCKET"];
    const saved = keys.map((key) => process.env[key]);
    try {
      for (const key of keys) delete process.env[key];
      const client = resolveKiriClient({ platform: "linux", dockerExecutable: "docker-test" });
      expect(client.argv).toEqual(["docker-test", "--host", "unix:///run/kiri/docker.sock"]);
      expect(client.managedService).toBe(true);
    } finally {
      keys.forEach((key, index) => {
        const value = saved[index];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      });
    }
  });

  test("routes Linux sandbox and Harness commands to the official Unix socket", async () => {
    const options = { platform: "linux", mode: "linux-socket", socket: "/run/kiri/docker.sock", dockerExecutable: "docker-test" } as const;
    const prefix = ["docker-test", "--host", "unix:///run/kiri/docker.sock"];
    const calls: string[][] = [];
    const provider = new KiriProvider({ ...options, runner: async (argv) => {
      calls.push(argv);
      return argv[3] === "info" ? result("Kiri\n") : result(JSON.stringify({ Id: `sha256:${"c".repeat(64)}`, RepoDigests: [spec.image] }));
    } });

    expect(await provider.health()).toMatchObject({ available: true, platform: "linux", machine: "linux-host" });
    expect(calls[0]).toEqual([...prefix, "info", "--format", "{{.OperatingSystem}}"]);
    expect(await provider.resolveImage(spec.image)).toBe(`sha256:${"c".repeat(64)}`);
    expect(calls[1]).toEqual([...prefix, "image", "inspect", "--format", "{{json .}}", spec.image]);

    const run = provider.buildRunArgv(spec);
    const harness = buildKiriHarnessCommand(spec.image, ["codex"], "none", options);
    for (const [index, argv] of [run, harness.argv].entries()) {
      expect(argv.slice(0, 4)).toEqual([...prefix, "run"]);
      expect(argv[argv.indexOf("--user") + 1]).toBe("10001:10001");
      expect(argv[argv.indexOf("--cap-drop") + 1]).toBe("ALL");
      if (index === 1) {
        expect(argv).not.toContain("--pids-limit");
        expect(argv).toContain("/tmp:rw,nosuid");
      }
      expect(argv[argv.indexOf("--network") + 1]).toBe("none");
      expect(argv).toContain("--init");
      expect(argv).toContain("--read-only");
      expect(argv).not.toContain("--mount");
    }
    expect(harness.env.DOCKER_CONTEXT).toBe("");
  });

  test("uses the configured Kiri endpoint when preheating a missing image", async () => {
    const calls: string[][] = [];
    const image = `registry.example/worker@sha256:${"b".repeat(64)}`;
    const provider = new KiriProvider({
      platform: "linux", mode: "linux-socket", socket: "/run/kiri/docker.sock", dockerExecutable: "docker-test", autoStart: false,
      runner: async (argv) => {
        calls.push(argv);
        if (argv[3] === "info") return result("Kiri");
        if (argv[3] === "image" && calls.filter((entry) => entry[3] === "image").length <= 2) return result("", "missing", 1);
        if (argv[3] === "pull") return result("pulled");
        return result(JSON.stringify({ Id: `sha256:${"c".repeat(64)}`, RepoDigests: [image] }));
      },
    });

    await expect(provider.ensureImage(image)).resolves.toBe(`sha256:${"c".repeat(64)}`);
    expect(calls.map((argv) => argv.slice(0, 5))).toEqual([
      ["docker-test", "--host", "unix:///run/kiri/docker.sock", "image", "inspect"],
      ["docker-test", "--host", "unix:///run/kiri/docker.sock", "image", "inspect"],
      ["docker-test", "--host", "unix:///run/kiri/docker.sock", "pull", image],
      ["docker-test", "--host", "unix:///run/kiri/docker.sock", "image", "inspect"],
    ]);
  });

  test("keeps locally built legacy pins when the Docker-compatible store has no manifest digest", async () => {
    const tag = "localhost/mao-managed/foreman-codex:acp";
    const id = `sha256:${"b".repeat(64)}`;
    const alias = `localhost/mao-managed/foreman-codex:sha256-${"b".repeat(64)}`;
    const calls: string[][] = [];
    const provider = new KiriProvider({
      platform: "linux", mode: "linux-socket", socket: "/run/kiri/docker.sock", dockerExecutable: "docker-test",
      runner: async (argv) => {
        const args = argv.slice(3);
        calls.push(args);
        if (args[0] === "info") return result("Kiri");
        if (args[0] === "build") return result(id);
        if (args[0] === "tag") return result();
        if (args.at(-1) === id || args.at(-1) === alias) return result(JSON.stringify({ Id: id, RepoTags: [alias], RepoDigests: [] }));
        return result("", "missing", 1);
      },
    });
    await expect(provider.buildImage("/fixture", tag)).resolves.toBe(`${tag}@${id}`);
    await expect(provider.resolveImage(`${tag}@${id}`)).resolves.toBe(id);
    expect(calls.find((args) => args[0] === "build")).toContain("--quiet");
    expect(calls.find((args) => args[0] === "build")).not.toContain("--pull=missing");
  });

  test("reuses the running service and shares one systemd start for concurrent readiness", async () => {
    const calls: string[][] = [];
    let healthy = false;
    const provider = new KiriProvider({
      platform: "linux",
      mode: "linux-socket",
      socket: "/run/kiri/docker.sock",
      dockerExecutable: "docker-test",
      runner: async (argv) => {
        calls.push(argv);
        if (argv[0] === "systemctl") { healthy = true; return result(); }
        return healthy ? result("Kiri") : result("", "offline", 1);
      },
    });
    const probes = await Promise.all([provider.ensureReady(), provider.ensureReady()]);
    expect(probes.every((health) => health.available)).toBe(true);
    expect((await provider.ensureReady()).available).toBe(true);
    expect(calls.filter((argv) => argv[0] === "systemctl")).toEqual([
      ["systemctl", "--no-ask-password", "start", "kiri.service"],
    ]);
  });

  test("starts the packaged service for the headless private socket", async () => {
    const calls: string[][] = [];
    let healthy = false;
    const provider = new KiriProvider({
      platform: "linux", mode: "linux-socket", socket: "/var/lib/kiri-daemon/.kiri/run/docker.sock", dockerExecutable: "docker-test",
      runner: async (argv) => {
        calls.push(argv);
        if (argv[0] === "systemctl") { healthy = true; return result(); }
        return healthy ? result("Kiri") : result("", "offline", 1);
      },
    });
    await expect(provider.ensureReady()).resolves.toMatchObject({ available: true, machine: "linux-host" });
    expect(calls.filter((argv) => argv[0] === "systemctl")).toEqual([
      ["systemctl", "--no-ask-password", "start", "kiri.service"],
    ]);
  });

  test("reports systemd failures and leaves custom sockets to their supervisor", async () => {
    const calls: string[][] = [];
    const runner = async (argv: string[]) => {
      calls.push(argv);
      return argv[0] === "systemctl" ? result("", "Interactive authentication required", 1) : result("", "connection refused", 1);
    };
    const managed = new KiriProvider({ platform: "linux", mode: "linux-socket", socket: "/run/kiri/docker.sock", runner });
    expect((await managed.ensureReady()).reason).toBe("connection refused. Interactive authentication required");
    const custom = new KiriProvider({ platform: "linux", mode: "linux-socket", socket: "/tmp/kiri.sock", runner });
    expect((await custom.ensureReady()).reason).toBe("connection refused");
    expect(calls.filter((argv) => argv[0] === "systemctl")).toHaveLength(1);
    expect(calls.at(-1)?.slice(1, 3)).toEqual(["--host", "unix:///tmp/kiri.sock"]);
  });

  test("polls headless API readiness using the injected monotonic clock", async () => {
    const clock = new FakeClock();
    let started = false;
    const provider = new KiriProvider({
      platform: "linux", mode: "linux-socket", socket: "/run/kiri/docker.sock", clock,
      runner: async (argv) => {
        if (argv[0] === "systemctl") { started = true; return result(); }
        return started && clock.monotonic() >= 0.4 ? result("Kiri") : result("", "connection refused", 1);
      },
    });
    expect((await provider.ensureReady()).available).toBe(true);
    expect(clock.monotonic()).toBeCloseTo(0.4);
  });

  test("reports packaged socket access failure without requesting a systemd start", async () => {
    const calls: string[][] = [];
    const provider = new KiriProvider({
      platform: "linux", mode: "linux-socket", socket: "/run/kiri/docker.sock",
      runner: async (argv) => {
        calls.push(argv);
        return result("", "permission denied while trying to connect to the docker API", 1);
      },
    });
    const health = await provider.health();
    expect(health.available).toBe(false);
    expect(health.reason).toContain('sudo kiri host-access "$USER"');
    expect(await provider.ensureReady()).toEqual(health);
    expect(calls.map((argv) => argv[3])).toEqual(["info", "info"]);
  });

  test("does not request a systemd start when the default endpoint identifies another engine", async () => {
    const calls: string[][] = [];
    const provider = new KiriProvider({
      platform: "linux", mode: "linux-socket", socket: "/run/kiri/docker.sock",
      runner: async (argv) => { calls.push(argv); return result("Docker"); },
    });
    expect(await provider.ensureReady()).toMatchObject({ available: false, reason: "The configured endpoint did not identify itself as Kiri" });
    expect(calls.map((argv) => argv[3])).toEqual(["info"]);
  });

  test("retains the official CLI and named-context modes", async () => {
    const cli = resolveKiriClient({ platform: "linux", mode: "kiri", kiriExecutable: "kiri-test", socket: "/tmp/kiri.sock" });
    expect(cli.argv).toEqual(["kiri-test"]);
    expect(cli.env.KIRI_SOCKET).toBe("/tmp/kiri.sock");
    const provider = new KiriProvider({ mode: "docker-context", context: "kiri-test", dockerExecutable: "docker-test", runner: async () => result("Docker Desktop") });
    expect(provider.buildRunArgv(spec).slice(0, 4)).toEqual(["docker-test", "--context", "kiri-test", "run"]);
    expect((await provider.health()).available).toBe(false);
  });

  test("rejects invalid endpoints and the host network", () => {
    expect(() => resolveKiriClient({ platform: "linux", mode: "linux-socket", socket: "relative.sock" })).toThrow("Invalid Kiri socket");
    expect(() => resolveKiriClient({ mode: "docker-context", context: "kiri;host" })).toThrow("Invalid Kiri Docker context");
    expect(() => buildKiriHarnessCommand(spec.image, ["codex"], "egress", { egressNetwork: "host" })).toThrow("Managed Kiri egress network");
    expect(() => new KiriProvider({ egressNetwork: "host" })).toThrow("Invalid managed egress network");
  });
});
