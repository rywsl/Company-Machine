import { lstatSync,readFileSync,realpathSync } from "node:fs";
import { join } from "node:path";
import { digestBytes } from "./legacy/foundation";
import { requireExecution } from "./execution-model";
import type { GitEnv } from "./git-projection";

/** Only the owner can install a repository-specific key. No path or key bytes
 * are accepted over the control protocol, or copied into the Git workspace. */
export function deployIdentity(root:string,repoId:string) {
  requireExecution(/^[a-z0-9][a-z0-9_-]{0,95}$/.test(repoId));
  const dir=join(realpathSync(root),"git-keys"),path=join(dir,repoId+".key");
  const folder=lstatSync(dir),info=lstatSync(path);
  requireExecution(folder.isDirectory()&&realpathSync(dir)===dir&&info.isFile()&&info.nlink===1&&
    info.size>0&&info.size<=65536&&realpathSync(path)===path&&!/[\r\n\0]/.test(path));
  if(process.platform!=="win32") {
    requireExecution((folder.mode&0o077)===0&&(info.mode&0o077)===0&&folder.uid===process.getuid?.()&&info.uid===folder.uid);
  }
  const bytes=readFileSync(path) as Buffer;
  try {
    const match=/^-----BEGIN (OPENSSH |RSA |EC |)PRIVATE KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END \1PRIVATE KEY-----\s*$/.exec(bytes.toString("ascii"));
    requireExecution(match);
    const body=Buffer.from(match[2],"base64");
    try {
      requireExecution(body.length>=32&&body.toString("base64")===match[2].replace(/[\r\n]/g,""));
      return {path,version:digestBytes(body)};
    }finally{body.fill(0);}
  } finally {bytes.fill(0);}
}

/** Restrict SSH to the registered key. A fixed command reads the path as one
 * argument from the environment, independent of spaces in the owner's directory. */
export function deployGitEnv(path:string):GitEnv {
  return {GIT_SSH_VARIANT:"ssh",MAO_GIT_DEPLOY_PATH:process.platform==="win32"?path.replaceAll("\\","/"):path,
    GIT_SSH_COMMAND:'ssh -F none -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o IdentityAgent=none -o IdentitiesOnly=yes -o AddKeysToAgent=no -o PreferredAuthentications=publickey -i "$MAO_GIT_DEPLOY_PATH"'};
}
