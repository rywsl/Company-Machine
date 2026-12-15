import { LocalProvider } from "../src/legacy/sandbox";
import { startEgressForwarder } from "../src/legacy/egress-forwarder";
import { KiriProvider, resolveKiriClient } from "./kiri";
import { PodmanProvider, resolvePodmanExecutable, type ContainerProvider } from "./podman";
import { getActivePlatformSettings } from "../src/platform-settings";

export function selectedContainerClient(name?: string, settings = getActivePlatformSettings().runtime) {
  // Callers requesting a container client explicitly (e.g. a pinned image)
  // use Podman unless Kiri was configured. Local jobs never need this client.
  const selected = name ?? (settings.provider === "local" ? "podman" : settings.provider);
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

export function selectedContainerProvider(name?: string, explicitClient?: ReturnType<typeof selectedContainerClient>): ContainerProvider {
  const settings = getActivePlatformSettings();
  if (!explicitClient && (name ?? settings.runtime.provider) === "local") {
    return new LocalProvider({}, plan => startEgressForwarder({ plan }));
  }
  const client = explicitClient ?? selectedContainerClient(name);
  const egressEnv = Object.fromEntries(["ALL_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"].flatMap((key) => {
    const value = process.env[key];
    return value ? [[key, value]] : [];
  }));
  const options = { egressNetwork: process.env.MAO_EGRESS_NETWORK, egressEnv, dockerhubMirror: settings.runtime.dockerhubMirror };
  if (client.kind === "kiri") return new KiriProvider({ ...options, client });
  return new PodmanProvider({ ...options, executable: client.argv[0] });
}
