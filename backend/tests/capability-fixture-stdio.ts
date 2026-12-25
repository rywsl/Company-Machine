// Dedicated test server. Communicates only on stdio, uses no files or upstream services.
import {lines,parse} from "../src/capabilities/common";
import {toolReply} from "./capability-fixtures";
for await(const line of lines((Bun as unknown as { stdin: Blob }).stdin.stream())){
  if(!line.trim())continue;
  const response=toolReply(parse(line));
  if(response)process.stdout.write(JSON.stringify(response)+"\n");
}
