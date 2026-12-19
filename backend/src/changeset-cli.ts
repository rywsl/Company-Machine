import { cliText, unknownCommand } from "./cli-messages";
import { readFileSync } from "node:fs";
import { loadDocuments } from "../mrl/factory/yamlio";
import type { ContainerProvider } from "../runtime/podman";
import { ChangeSetReviewer } from "./legacy/change-review";
import { ChangeSetStages } from "./legacy/change-stages";
import { GovernanceSafeMode } from "./legacy/change-rollout";
import { ChangeSetStore } from "./legacy/changesets";
import type { Context } from "./legacy/context";
import { FactoryError } from "./legacy/errors";
import { canonicalJson } from "./legacy/foundation";
import { EpochStore } from "./legacy/registry-epochs";

type GovernanceCliOptions = {
  registry?: string;
  provider?: () => ContainerProvider | Promise<ContainerProvider>;
};

export const changesetCommands = { governance: ["tick", "continue", "review-once", "safe-mode"], changeset: [
  "propose FILE --commit COMMIT --by ACTOR", "ls [--state STATE]", "show ID", "advance ID",
  "review ID --runtime RUNTIME --verdict approve|deny --by ACTOR [--note TEXT]", "withdraw ID --by ACTOR",
  "signoff ID approve|deny --by human:NAME [--note TEXT]",
] };

export async function runGovernanceCli(context: Context, operation: string, args: string[], options: GovernanceCliOptions = {}): Promise<number> {
  if (args.length || !changesetCommands.governance.includes(operation)) {
    throw new FactoryError("CLI_USAGE", cliText("usage", "factory governance tick|continue|review-once|safe-mode"));
  }
  const epochs = await EpochStore.open(context, options);
  if (operation === "safe-mode") {
    console.log(canonicalJson(new GovernanceSafeMode(context).current()));
    return 0;
  }
  const changesets = new ChangeSetStore(context, epochs);
  if (operation === "review-once") {
    const result = await new ChangeSetReviewer(changesets).runOnce();
    console.log(canonicalJson(result));
    return result?.state === "failed" ? 1 : 0;
  }
  const stages = new ChangeSetStages(changesets, { provider: options.provider });
  const result = operation === "continue" ? await stages.continueAccepted() : await stages.tick();
  console.log(canonicalJson(result));
  return 0;
}

export async function runChangeSetCli(context: Context, operation: string, args: string[], options: GovernanceCliOptions = {}): Promise<number> {
  const usage = (message: string) => new FactoryError("CLI_USAGE", message);
  const optionNames: Record<string, string[]> = {
    ls: ["--state"], propose: ["--commit", "--by"], review: ["--runtime", "--verdict", "--by", "--note"],
    withdraw: ["--by"], advance: [], show: [], signoff: ["--by", "--note"],
  };
  if (!Object.hasOwn(optionNames, operation)) throw usage(unknownCommand("changeset", operation));
  const allowed = new Set(optionNames[operation]);
  const flags = new Map<string, string>();
  let target: string | undefined;
  let decision: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith("-") && target === undefined && operation !== "ls") { target = token; continue; }
    if (!token.startsWith("-") && decision === undefined && operation === "signoff") { decision = token; continue; }
    if (!allowed.has(token) || flags.has(token)) throw usage(cliText("unexpected", token));
    const value = args[++i];
    if (!value || value.startsWith("-")) throw usage(cliText("value", token));
    flags.set(token, value);
  }
  if (operation !== "ls" && !target) throw usage(cliText("required", operation === "propose" ? "FILE" : "ID"));
  const commit = flags.get("--commit"), by = flags.get("--by");
  if (operation === "propose" && (!commit || !by)) throw usage(cliText("required", "--commit COMMIT --by ACTOR"));
  const runtime = flags.get("--runtime"), verdict = flags.get("--verdict");
  if (operation === "review" && (!runtime || !verdict || !by)) throw usage(cliText("required", "--runtime RUNTIME --verdict approve|deny --by ACTOR"));
  if (operation === "withdraw" && !by) throw usage(cliText("required", "--by ACTOR"));
  if (operation === "signoff" && (!decision || !by)) throw usage(cliText("required", "approve|deny --by human:NAME"));
  const changesets = new ChangeSetStore(context, await EpochStore.open(context, options));
  if (operation === "propose") {
    let documents;
    try { documents = loadDocuments(readFileSync(target!, "utf8")); }
    catch { throw new FactoryError("CHANGESET_INVALID", cliText("read", "ChangeSet"), { file: target }); }
    if (documents.length !== 1) throw new FactoryError("CHANGESET_INVALID", cliText("oneValue", "ChangeSet"), { file: target });
    console.log(canonicalJson(await changesets.propose(documents[0].data, commit!, { by: by! })));
  } else if (operation === "advance") {
    console.log(canonicalJson(await new ChangeSetStages(changesets, { provider: options.provider }).advance(target!)));
  } else if (operation === "review") {
    const id = await changesets.addReview(target!, { runtime: runtime!, verdict: verdict!, by: by!, note: flags.get("--note") ?? "" });
    console.log(canonicalJson({ id }));
  } else if (operation === "withdraw") {
    console.log(canonicalJson(changesets.withdraw(target!, by!)));
  } else if (operation === "signoff") {
    console.log(canonicalJson(changesets.signoff(target!, decision!, by!, flags.get("--note") ?? "")));
  } else {
    console.log(canonicalJson(operation === "show" ? changesets.get(target!) : changesets.list(flags.get("--state"))));
  }
  return 0;
}
