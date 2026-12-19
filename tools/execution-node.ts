import { resolve } from "node:path";
import { ExecutionNode } from "../backend/src/execution-node";
import { capacity, configuredCapacity, executionProtocol, executionVersion, localCapacity } from "../backend/src/execution-model";
import { activeWorker, changeWorker } from "./execution-update";

const [, , command,address] = process.argv;
const root=resolve(process.env.MAO_NODE_ROOT??".factory/execution-node");
if(command==="browser-login"){
  if(!address||process.argv.length!==4) {
    console.error("bun --no-env-file tools/execution-node.ts browser-login <resourceId>");
    process.exit(2);
  }
  const controller=new AbortController();
  for(const sig of ["SIGTERM","SIGINT"])process.once(sig,()=>controller.abort());
  try {
    const {loginBrowser}=await import("../backend/src/host-browser-login");
    await loginBrowser(root,address,controller.signal);
    console.log("专用浏览器已关闭，请核对本机账号并重新授权。");
    process.exit(0);
  } catch {
    console.error("无法打开专用登录窗口，请核对本机浏览器、设备登记和档案占用情况。");
    process.exit(1);
  }
}
if (!address||!["pair","run","activate","rollback","probe","check","serve"].includes(command)) {
  console.error("bun --no-env-file tools/execution-node.ts pair|run|activate|rollback https://manager [bundle sha256:...]");
  process.exit(2);
}
const capability=await configuredCapacity(process.env.MAO_NODE_CAPABILITIES);
const cacheBytes=process.env.MAO_NODE_CACHE_MIB===undefined?undefined:Number(process.env.MAO_NODE_CACHE_MIB)*1048576;
const node=new ExecutionNode({root,address,name:process.env.MAO_NODE_NAME,capability,cacheBytes});
const receipt={version:executionVersion,protocol:executionProtocol};
if (command==="check") {
  capacity(capability??localCapacity());
  console.log(JSON.stringify(receipt));
} else if (command==="probe") {
  try {
    const {hostId}=await node.start(true);
    console.log(JSON.stringify({...receipt,hostId}));
  } finally {await node.close();}
} else if (command==="activate"||command==="rollback") {
  const candidate=command==="activate"?{source:process.argv[4],id:process.argv[5]}:undefined;
  console.log(JSON.stringify(await changeWorker(root,address,candidate)));
} else if (command==="pair") {
  const invitation=process.env.MAO_NODE_INVITATION;
  if (!invitation) throw new Error("MAO_NODE_INVITATION required");
  console.log(JSON.stringify(await node.pair(invitation)));
} else {
  const path=command==="run"?await activeWorker(root):undefined;
  if (path) {
    const child=Bun.spawn([process.execPath,"--no-install","--no-env-file",path,"serve",address],
      {stdin:"ignore",stdout:"inherit",stderr:"inherit"});
    for(const sig of ["SIGTERM","SIGINT"]) process.once(sig,()=>child.kill());
    process.exit(await child.exited);
  }
  for (const sig of ["SIGTERM","SIGINT"]) process.once(sig,()=>{void node.close().finally(()=>process.exit(0));});
  await node.serve();
}
