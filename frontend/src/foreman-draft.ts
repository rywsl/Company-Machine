import type { ContextReference } from "./types";

interface Draft {
  input: { text: string; mentionQuery: string | null };
  target?: { id: string };
  attachments: File[];
  references: ContextReference[];
  sending: boolean;
  startingNewSession: boolean;
}

const emptyInput = { text: "", mentionQuery: null };

function createDraft() {
  let draft: Draft = { input: emptyInput, attachments: [], references: [], sending: false, startingNewSession: false };
  const listeners = new Set<() => void>();
  const update = (patch: Partial<Draft>) => {
    draft = { ...draft, ...patch };
    listeners.forEach(listener => listener());
  };
  return {
    getSnapshot: () => draft,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update,
    addReference(ref: ContextReference) {
      if (draft.references.some(item => item.id === ref.id && item.kind === ref.kind)) return;
      update({ references: [...draft.references, { ...ref }] });
    },
    sent(submitted: Draft) {
      // New edits, including reselecting the same target, have a different identity.
      update({
        sending: false,
        input: draft.input === submitted.input ? emptyInput : draft.input,
        target: draft.target === submitted.target ? undefined : draft.target,
        attachments: draft.attachments.filter(file => !submitted.attachments.includes(file)),
        references: draft.references.filter(ref => !submitted.references.includes(ref)),
      });
    },
  };
}

export type ForemanDraft = ReturnType<typeof createDraft>;

// The App owns the drafts while only the open composer subscribes to keystrokes.
export function createForemanDrafts() {
  const drafts = new Map<string, ForemanDraft>();
  return (scope: string) => {
    let draft = drafts.get(scope);
    if (!draft) {
      draft = createDraft();
      drafts.set(scope, draft);
    }
    return draft;
  };
}
