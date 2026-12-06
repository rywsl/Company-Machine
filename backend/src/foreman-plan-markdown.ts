type Proposal = { start: number; end: number; body: string; complete: boolean };

export function foremanPlanMarkdown(text: string): { prose: string; proposals: Proposal[] } {
  const proposals: Proposal[] = [];
  let fence: string | undefined;
  let open: { start: number; bodyStart: number } | undefined;
  let offset = 0;
  for (const row of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const start = offset;
    offset += row.length;
    const line = row.trim();
    const delimiter = /^(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length && delimiter.length === line.length) fence = undefined;
      continue;
    }
    if (fence) continue;
    if (line === "<proposed_plan>" && !open) open = { start, bodyStart: offset };
    if (line === "</proposed_plan>" && open) {
      proposals.push({ start: open.start, end: offset, body: text.slice(open.bodyStart, start).trim(), complete: true });
      open = undefined;
    }
  }
  if (open) proposals.push({ start: open.start, end: text.length, body: text.slice(open.bodyStart).trim(), complete: false });
  let consumed = 0;
  let prose = "";
  for (const plan of proposals) {
    prose += text.slice(consumed, plan.start);
    consumed = plan.end;
  }
  return { prose: prose + text.slice(consumed), proposals };
}
