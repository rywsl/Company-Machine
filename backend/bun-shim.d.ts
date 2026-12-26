declare module "*.yaml" { const source: string; export default source; }
declare module "*.mrl" {
  const source: string;
  export default source;
}

declare module "*.md" {
  const source: string;
  export default source;
}

declare module "*/deploy/harness/deepseek-ptc-types.mjs" {
  export function stripTypeScriptTypes(source: string): string;
}

declare module "*.mjs" {
  const source: string;
  export default source;
}

declare module "bun:sqlite" {
  export const constants: { SQLITE_OPEN_READONLY: number; SQLITE_OPEN_URI: number };
  export interface Statement<T = any> {
    readonly isFinalized: boolean;
    all(...args: any[]): T[];
    get(...args: any[]): T | null;
    run(...args: any[]): { changes?: number; lastInsertRowid?: number | bigint };
    finalize(): void;
  }

  export class Database {
    constructor(path: string, options?: number | { create?: boolean; readonly?: boolean; safeIntegers?: boolean });
    static deserialize(bytes: Uint8Array, readonly?: boolean): Database;
    exec(sql: string): void;
    transaction<T>(callback: () => T): { (): T; immediate(): T };
    prepare<T = any>(sql: string): Statement<T>;
    query<T = any>(sql: string): Statement<T>;
    close(force?: boolean): void;
  }
}

declare module "node:url" {
  export function pathToFileURL(path: string): URL;
}

declare module "node:util" {
  export function parseArgs<T extends Record<string, { type: "string" | "boolean"; multiple?: boolean }>>(config: {
    args: string[]; options: T; strict: true;
  }): { values: { [K in keyof T]?: T[K]["multiple"] extends true ? string[] : T[K]["type"] extends "boolean" ? boolean : string } };
  export function isDeepStrictEqual(a: unknown, b: unknown): boolean;
}

declare module "node:vm" {
  export function runInNewContext(source: string, context?: Record<string, unknown>): unknown;
}

declare module "node:zlib" {
  export function crc32(data: Uint8Array): number;
  export function deflateRawSync(bytes: Uint8Array): Buffer;
  export function deflateSync(bytes: Uint8Array): Buffer;
  export function inflateSync(bytes: Uint8Array, options?: { maxOutputLength?: number }): Buffer;
}

declare module "node:crypto" {
  export interface KeyObject {
    readonly asymmetricKeyType?: string;
    export(options: { format: "pem"; type: "spki" }): string;
  }
  export function createPrivateKey(input: string): KeyObject;
  export function createPublicKey(input: string | KeyObject): KeyObject;
  export function sign(algorithm: null | "RSA-SHA256", data: Uint8Array, key: KeyObject): Buffer;
  export function verify(algorithm: null, data: Uint8Array, key: KeyObject, signature: Uint8Array): boolean;
  export function generateKeyPairSync(algorithm: "ed25519", options: {
    publicKeyEncoding: { type: "spki"; format: "pem" };
    privateKeyEncoding: { type: "pkcs8"; format: "pem" };
  }): { publicKey: string; privateKey: string };
  export const randomUUID: () => string;
  export const randomBytes: (size: number) => any;
  export const createHmac: (algorithm: string, key: unknown) => { update(value: unknown): any; digest(format?: string): any };
  export const timingSafeEqual: (left: Uint8Array, right: Uint8Array) => boolean;
  export const createHash: (algorithm: string) => { update(value: unknown): any; digest(format: "hex"): string };
  export const createCipheriv: (...args: any[]) => any;
  export const createDecipheriv: (...args: any[]) => any;
}

declare module "node:fs" {
  export const openSync: (path: string, flags: string | number) => number;
  export const fstatSync: (fd: number) => ReturnType<typeof lstatSync>;
  export const closeSync: (fd: number) => void;
  export const rmdirSync: (path: string) => void;
  export const appendFileSync: (path: string, data: string, options?: string) => void;
  export const constants: {
    readonly COPYFILE_EXCL: number;
    readonly O_RDONLY: number;
    readonly O_NOFOLLOW?: number;
    readonly O_NONBLOCK?: number;
  };
  export const linkSync: (source: string, target: string) => void;
  export const symlinkSync: (target: string, path: string, type?: "file" | "dir" | "junction") => void;
  export const mkdirSync: (...args: any[]) => void;
  export const mkdtempSync: (prefix: string) => string;
  export const readdirSync: (...args: any[]) => any[];
  export const statSync: (...args: any[]) => any;
  export const lstatSync: (...args: any[]) => any;
  export const realpathSync: (path: string) => string;
  export const cpSync: (...args: any[]) => void;
  export const copyFileSync: (source: string, target: string, mode?: number) => void;
  export const renameSync: (...args: any[]) => void;
  export const unlinkSync: (...args: any[]) => void;
  export const rmSync: (...args: any[]) => void;
  export const readFileSync: (...args: any[]) => any;
  export const writeFileSync: (...args: any[]) => void;
  export const chmodSync: (...args: any[]) => void;
  export const existsSync: (...args: any[]) => boolean;
}

declare module "node:os" {
  export const tmpdir: () => string;
  export const hostname: () => string;
  export const userInfo: () => { homedir: string; uid: number };
}

declare module "node:path" {
  export const sep: string;
  export const delimiter: string;
  export const parse: (path: string) => { root: string; dir: string; base: string; ext: string; name: string };
  export const isAbsolute: (path: string) => boolean;
  export const dirname: (path: string) => string;
  export const extname: (path: string) => string;
  export const join: (...parts: string[]) => string;
  export const basename: (path: string) => string;
  export const resolve: (...parts: string[]) => string;
  export const relative: (from: string, to: string) => string;
  export const normalize: (path: string) => string;
}

declare module "node:fs/promises" {
  export const chmod: (path: string, mode: number) => Promise<void>;
  export const symlink: (target: string, path: string) => Promise<void>;
  export const lstat: (path: string) => Promise<ReturnType<typeof import("node:fs").lstatSync>>;
  export const realpath: (path: string) => Promise<string>;
  export const open: (path: string, flags: string | number, mode?: number) => Promise<{
    read(buffer: Uint8Array, offset: number, length: number, position: number | null): Promise<{ bytesRead: number }>;
    write(buffer: Uint8Array, offset: number, length: number, position: number | null): Promise<{ bytesWritten: number }>;
    writeFile(data: string | Uint8Array): Promise<void>;
    truncate(length: number): Promise<void>;
    sync(): Promise<void>;
    stat(): Promise<ReturnType<typeof import("node:fs").lstatSync>>;
    utimes(atime: Date, mtime: Date): Promise<void>;
    close(): Promise<void>;
  }>;
  export const copyFile: (source: string, target: string, mode?: number) => Promise<void>;
  export const mkdir: (...args: any[]) => Promise<void>;
  export const mkdtemp: (prefix: string) => Promise<string>;
  export const rm: (...args: any[]) => Promise<void>;
  export const unlink: (path: string) => Promise<void>;
  export const readdir: (...args: any[]) => Promise<any[]>;
  export const readFile: (...args: any[]) => Promise<any>;
  export const rename: (...args: any[]) => Promise<void>;
  export const stat: (...args: any[]) => Promise<any>;
  export const writeFile: (...args: any[]) => Promise<void>;
}

declare module "bun:test" {
  export const describe: (name: string, body: () => void) => void;
  export const test: (name: string, bodyOrOptions: (() => void | Promise<void>) | { timeout?: number }, body?: () => void | Promise<void>) => void;
  export const expect: { (value: any): any; stringContaining(value: string): unknown };
}

declare const Bun: {
  readonly version: string;
  Transpiler: new (options: { loader: "ts" | "js"; macro: false }) => { scan(source: string): unknown };
  Archive: new (bytes: Uint8Array) => { files(): Promise<Map<string, File>> };
  zstdDecompressSync(bytes: Uint8Array): Uint8Array;
  SQL: new (url: string, options?: Record<string, unknown>) => {
    unsafe<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
    reserve(): Promise<{
      unsafe<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<R[]>;
      release(): void;
    }>;
    begin<T>(work: (transaction: {
      unsafe<R = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<R[]>;
    }) => Promise<T> | T): Promise<T>;
    close(): Promise<void>;
    readonly options?: Record<string, unknown>;
  };
  argv: string[];
  which(executable: string): string | null;
  build(options: { entrypoints: string[]; target: "bun" }): Promise<{ outputs: Blob[] }>;
  Glob: new (pattern: string) => { match(path: string): boolean; scanSync(root: string): Iterable<string> };
  YAML: { parse(source: string): unknown; stringify(value: unknown): string };
  spawnSync(argv: string[], options?: { cwd?: string; stdin?: "ignore" | Uint8Array; stdout?: "pipe" | "inherit"; stderr?: "pipe" | "inherit" | "ignore";
    env?: Record<string, string | undefined>; timeout?: number; windowsHide?: boolean }): { exitCode: number; stdout: Uint8Array; stderr: Uint8Array };
  spawn(argv: string[], options: {
    cwd?: string; env?: Record<string, string | undefined>;
    stdout?: "pipe" | "ignore" | "inherit"; stderr?: "pipe" | "ignore" | "inherit"; stdin?: "pipe" | "ignore" | "inherit";
    timeout?: number; windowsHide?: boolean;
  }): {
    stdout: ReadableStream<Uint8Array>; stderr: ReadableStream<Uint8Array>;
    stdin?: { write(value: string | Uint8Array): number; flush(): number | Promise<number>; end(): void };
    pid: number; exitCode: number | null; exited: Promise<number>; kill(signal?: string | number): void;
  };
  serve(options: { port: number; hostname?: string; tls?: {key:Blob;cert:Blob}; websocket?: typeof import("./src/browser-socket").viewerWebSocket;
    fetch: (request: Request, server: import("./src/browser-socket").UpgradeServer & { timeout(request: Request, seconds: number): void }) => Response | undefined | Promise<Response | undefined> }): { url: URL; port: number; stop(closeActiveConnections?:boolean): Promise<void> };
  file(path: string): Blob & { json(): Promise<unknown> };
  write(path: string, source: unknown): Promise<number>;
};
declare const process: { env: Record<string, string | undefined>; execPath: string; platform: string; arch: string; argv: string[]; pid: number; getuid?(): number; kill(pid: number, signal: 0): boolean; cwd(): string; exit(code?: number): never; exitCode?: number; stdout: { write(value: string): boolean }; stderr: { write(value: string): boolean } };
declare const Buffer: {
  alloc(size: number): Buffer;
  from(value: any, encoding?: string): any;
  from(value: ArrayBufferLike, offset: number, length: number): any;
  byteLength(value: string | ArrayBuffer | ArrayBufferView, encoding?: string): number;
  concat(values: any[]): any;
};
type Buffer = any;
declare namespace NodeJS { type ProcessEnv = Record<string, string | undefined>; }
interface ImportMeta { main?: boolean; dir: string }
