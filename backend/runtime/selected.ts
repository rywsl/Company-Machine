import { KiriProvider } from "./kiri";
import { PodmanProvider, type ContainerProvider } from "./podman";
import { getActivePlatformSettings } from "../src/platform-settings";

export function selectedContainerProvider(name?: string): ContainerProvider {
  const settings = getActivePlatformSettings();
  const selected = name ?? settings.runtime.provider;
  const egressEnv = Object.fromEntries(["ALL_PROXY", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"].flatMap((key) => {
    const value = process.env[key];
    return value ? [[key, value]] : [];
  }));
  const options = { egressNetwork: process.env.MAO_EGRESS_NETWORK, egressEnv, dockerhubMirror: settings.runtime.dockerhubMirror };
  if (selected === "kiri") return new KiriProvider({
    ...options,
    socket: settings.runtime.kiriSocket,
    mode: settings.runtime.kiriMode === "linux-socket" ? "linux-socket" : settings.runtime.kiriMode === "wsl" ? "kiri" : undefined,
  });
  if (selected === "podman") return new PodmanProvider({ ...options, executable: settings.runtime.podmanExecutable });
  throw new Error(`Unknown container runtime: ${selected}`);
}
