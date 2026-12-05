import { createConnection, createServer, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";
import { allocatedDatabasePort } from "../runtime/machine-service-ports";

const protocolV3 = 196608;
const sslRequest = 80877103;
const gssRequest = 80877104;
const maxStartup = 10_000;
const localhost = "127.0.0.1";
const sslPacket = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

function refuse(client: Socket, code: string) {
  const body = Buffer.from(`SFATAL\0C${code}\0MMachine PostgreSQL connection unavailable\0\0`);
  const message = Buffer.alloc(5);
  message[0] = 69;
  message.writeUInt32BE(body.length + 4, 1);
  client.end(Buffer.concat([message, body]));
}

export function postgresEndpoint(dsn: string) {
  const url = new URL(dsn);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const user = decodeURIComponent(url.username);
  const database = decodeURIComponent(url.pathname.slice(1));
  const password = decodeURIComponent(url.password);
  const sslmode = url.searchParams.get("sslmode") ?? "verify-full";
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !host || !user || !database || !password || url.hash
    || [user, database, password].some((value) => value.includes("\0"))
    || !["disable", "require", "verify-full"].includes(sslmode) || [...url.searchParams.keys()].some((key) => key !== "sslmode")) {
    throw new Error("invalid Machine PostgreSQL connection settings");
  }
  url.searchParams.set("sslmode", sslmode);
  return { url, host, port: Number(url.port || 5432), user, database, sslmode };
}

function validateStartup(payload: Buffer, endpoint: ReturnType<typeof postgresEndpoint>): void {
  const fields = payload.subarray(8).toString("utf8").split("\0");
  if (fields.pop() !== "" || fields.pop() !== "" || fields.length % 2) throw new Error("invalid PostgreSQL startup message");
  const parameters = new Map<string, string>();
  for (let index = 0; index < fields.length; index += 2) {
    const key = fields[index];
    if (!key || parameters.has(key)) throw new Error("invalid PostgreSQL startup parameters");
    parameters.set(key, fields[index + 1]);
  }
  if (parameters.get("user") !== endpoint.user || parameters.get("database") !== endpoint.database
    || parameters.has("replication") || parameters.has("options")) throw new Error("PostgreSQL connection outside approved resource");
}

function connectUpstream(endpoint: ReturnType<typeof postgresEndpoint>, onSocket: (socket: Socket) => void): Promise<Socket> {
  const socket = createConnection({ host: endpoint.host, port: endpoint.port });
  onSocket(socket);
  socket.setTimeout(10_000, () => socket.destroy(new Error("PostgreSQL connection timeout")));
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error("Machine PostgreSQL backend disconnected"));
    socket.once("close", fail);
    socket.once("connect", () => {
      if (endpoint.sslmode === "disable") {
        socket.setTimeout(0);
        resolve(socket);
        return;
      }
      socket.once("data", (data) => {
        if (data.length !== 1 || data[0] !== 83) {
          socket.destroy();
          return;
        }
        const secure = connectTls({ socket, servername: !endpoint.host.includes(":") && !/^\d+(?:\.\d+){3}$/.test(endpoint.host) ? endpoint.host : undefined,
          host: endpoint.host, rejectUnauthorized: endpoint.sslmode === "verify-full" });
        onSocket(secure);
        secure.once("close", fail);
        secure.once("secureConnect", () => {
          socket.setTimeout(0);
          resolve(secure);
        });
      });
      socket.write(sslPacket);
    });
  });
}

export async function openMachinePostgresRelay(dsn: string, guestPort: number, gate = () => false) {
  const endpoint = postgresEndpoint(dsn);
  const sockets = new Set<Socket>();
  const authenticated = new Set<Socket>();
  let paused = false;
  let closed = false;
  const server = createServer((client) => {
    if (closed) { client.destroy(); return; }
    sockets.add(client);
    let upstream: Socket | undefined;
    let startup = Buffer.alloc(0);
    let negotiations = 0;
    client.once("error", () => client.destroy());
    client.once("close", () => { sockets.delete(client); authenticated.delete(client); upstream?.destroy(); });
    client.setTimeout(10_000, () => client.destroy());
    const authenticate = (chunk: Buffer) => {
      startup = Buffer.concat([startup, chunk]);
      if (startup.length > maxStartup) { client.destroy(); return; }
      while (startup.length >= 8) {
        const length = startup.readUInt32BE(0);
        const protocol = startup.readUInt32BE(4);
        if (length < 8 || length > maxStartup) { client.destroy(); return; }
        if (startup.length < length) return;
        if (length === 8 && (protocol === sslRequest || protocol === gssRequest) && negotiations++ < 2) {
          client.write("N");
          startup = startup.subarray(8);
          continue;
        }
        if (protocol !== protocolV3) { client.destroy(); return; }
        if (paused || gate()) { refuse(client, "57P03"); return; }
        try { validateStartup(startup.subarray(0, length), endpoint); }
        catch { refuse(client, "28000"); return; }
        authenticated.add(client);
        client.pause();
        client.removeListener("data", authenticate);
        void connectUpstream(endpoint, (socket) => {
          upstream = socket;
          socket.once("error", () => client.destroy());
          sockets.add(socket);
          socket.once("close", () => sockets.delete(socket));
        }).then((socket) => {
          if (client.destroyed || paused || gate()) { socket.destroy(); client.destroy(); return; }
          client.setTimeout(0);
          socket.write(startup);
          socket.pipe(client);
          client.pipe(socket);
          client.resume();
        }).catch(() => client.destroy());
        return;
      }
    };
    client.on("data", authenticate);
  });
  server.maxConnections = 128;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: localhost, port: 0 }, () => { server.removeListener("error", reject); resolve(); });
  });
  server.on("error", () => { for (const socket of sockets) socket.destroy(); });
  const pollGate = setInterval(() => { if (gate()) for (const socket of authenticated) socket.destroy(); }, 100);
  (pollGate as unknown as { unref(): void }).unref();
  const hostPort = (server.address() as { port: number }).port;
  const localUrl = new URL(endpoint.url);
  localUrl.hostname = localhost;
  localUrl.port = String(guestPort);
  localUrl.searchParams.set("sslmode", "disable");
  return {
    env: { DATABASE_URL: localUrl.toString() },
    tcpForward: allocatedDatabasePort(guestPort, hostPort),
    setPaused(value: boolean) {
      paused = value;
      if (paused) for (const socket of authenticated) socket.destroy();
    },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(pollGate);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
