declare module "node:crypto" {
  export const createHash: any;
  export const randomBytes: any;
  export const randomUUID: any;
}

declare module "node:fs" {
  export const readFileSync: any;
}
