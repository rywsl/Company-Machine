import { resolve } from "node:path";
import { ExecutionNode } from "../backend/src/execution-node";
import { capacity } from "../backend/src/execution-model";

const [, , command,address] = process.argv;
if (!address||!["pair","run"].includes(command)) {
  console.error("bun --no-env-file tools/execution-node.ts pair|run https://manager");
  process.exit(2);
}
const root=resolve(process.env.MAO_NODE_ROOT??".factory/execution-node");
const capability=process.env.MAO_NODE_CAPABILITIES
  ?capacity(await Bun.file(resolve(process.env.MAO_NODE_CAPABILITIES)).json()):undefined;
const node=new ExecutionNode({root,address,name:process.env.MAO_NODE_NAME,capability});
if (command==="pair") {
  const invitation=process.env.MAO_NODE_INVITATION;
  if (!invitation) throw new Error("MAO_NODE_INVITATION required");
  console.log(JSON.stringify(await node.pair(invitation)));
} else {
  for (const sig of ["SIGTERM","SIGINT"]) process.once(sig,()=>{void node.close().finally(()=>process.exit(0));});
  await node.serve();
}
