/** Neither Harness prose nor a successful mailbox write proves that the Operator can proceed. */
export function resourceTurnReply(input: {
  status: "waiting" | "queued" | "paused" | "rebuilt";
  reason?: string;
  replacementRunId?: string;
  replacementStatus?: string;
  verified?: boolean;
}): string {
  if (input.status === "rebuilt") {
    const prefix = `原运行已取消，已按当前架构创建新运行${input.replacementRunId ? " " + input.replacementRunId : ""}。`;
    if (input.verified) return prefix + "业务验收已通过。";
    switch (input.replacementStatus) {
      case "queued": return prefix + "新运行已排队，等待执行和业务验收。";
      case "running": return prefix + "新运行正在执行，等待业务验收。";
      case "paused": return prefix + "新运行已暂停，尚未确认业务验收结果。";
      case "failed": return prefix + "新运行执行失败，业务验收未通过。";
      case "cancelled": return prefix + "新运行已取消，尚未确认业务验收结果。";
      case "completed": return prefix + "新运行已结束，尚未确认业务验收结果。";
      default: return prefix + "尚未确认业务验收结果。";
    }
  }
  if (input.status === "queued") return "已核实所需资源，原任务已重新排队，等待执行和业务验收。";
  if (input.status === "paused") return "已核实所需资源，原任务仍处于暂停状态，恢复后才能继续执行。";
  if (input.reason === "operator-resource-rebuild-required") {
    return "主 Machine 绑定已变更，原运行仍在等待资源。需要按当前架构重建运行，才能继续执行。";
  }
  return "尚未核实所需资源已就绪，原任务仍在等待资源，未重新调度。";
}
