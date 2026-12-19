import { resolve } from "node:path";
import { ExecutionNode } from "../backend/src/execution-node";
import { capacity, executionProtocol, executionVersion, localCapacity } from "../backend/src/execution-model";
import { activeWorker, changeWorker } from "./execution-update";

const [, , command,address] = process.argv;
if (!address||!["pair","run","activate","rollback","probe","check","serve"].includes(command)) {
  console.error("bun --no-env-file tools/execution-node.ts pair|run|activate|rollback https://manager [bundle sha256:...]");
  process.exit(2);
}
const root=resolve(process.env.MAO_NODE_ROOT??".factory/execution-node");
const capability=process.env.MAO_NODE_CAPABILITIES
  ?capacity(await Bun.file(resolve(process.env.MAO_NODE_CAPABILITIES)).json()):undefined;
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
