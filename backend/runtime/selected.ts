import { KiriProvider, resolveKiriClient } from "./kiri";
import { PodmanProvider, resolvePodmanExecutable, type ContainerProvider } from "./podman";
import { getActivePlatformSettings } from "../src/platform-settings";

export function selectedContainerClient(name?: string, settings = getActivePlatformSettings().runtime) {
  const selected = name ?? settings.provider;
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && /^(?:CONTAINER_|CONTAINERS_|PODMAN_|DOCKER_|XDG_|SSH_AUTH_SOCK$|REGISTRY_AUTH_FILE$|STORAGE_(?:DRIVER|OPTS)$)/.test(key)) env[key] = value;
  }
  if (selected === "kiri") {
    const mode = settings.kiriMode === "linux-socket" && process.platform !== "win32" ? "linux-socket"
      : settings.kiriMode !== "auto" ? "kiri" : undefined;
    const client = resolveKiriClient({ mode, socket: settings.kiriSocket });
    return { ...client, kind: "kiri" as const, env: { ...env, ...client.env } };
  }
  if (selected === "podman") return { kind: "podman" as const, argv: [resolvePodmanExecutable(settings.podmanExecutable)], env };
  throw new Error(`Unknown container runtime: ${selected}`);
}

export function selectedContainerProvider(name?: string, client = selectedContainerClient(name)): ContainerProvider {
  const settings = getActivePlatformSettings();
  const egressEnv = Object.fromEntries(["ALL_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"].flatMap((key) => {
    const value = process.env[key];
    return value ? [[key, value]] : [];
  }));
  const options = { egressNetwork: process.env.MAO_EGRESS_NETWORK, egressEnv, dockerhubMirror: settings.runtime.dockerhubMirror };
  if (client.kind === "kiri") return new KiriProvider({ ...options, client });
  return new PodmanProvider({ ...options, executable: client.argv[0] });
}
