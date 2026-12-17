import type { ContextReference, ForemanHistoryItem } from "./types";
import type { ForemanBoundary } from "./foreman-talk-history";

interface Draft {
  input: { text: string; mentionQuery: string | null };
  target?: { id: string };
  attachments: File[];
  references: ContextReference[];
  sending: boolean;
  startingNewSession: boolean;
  boundary: ForemanBoundary;
  history?: ForemanHistoryItem;
}

const emptyInput = { text: "", mentionQuery: null };

function readBoundary(key: string): ForemanBoundary {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "null");
    if (stored && typeof stored.resetAt === "string" && Array.isArray(stored.inboxes) && Array.isArray(stored.messages)) {
      return { resetAt: stored.resetAt, inboxes: new Set(stored.inboxes), messages: new Set(stored.messages) };
    }
    const hidden = JSON.parse(localStorage.getItem("mao.foreman.hidden.全局工厂") ?? "[]");
    return { resetAt: "", inboxes: new Set(), messages: new Set(Array.isArray(hidden) ? hidden : []) };
  } catch {
    return { resetAt: "", inboxes: new Set(), messages: new Set() };
  }
}

function createDraft(scope: string) {
  const key = `mao.foreman.session.${JSON.stringify(scope)}`;
  let draft: Draft = { input: emptyInput, attachments: [], references: [], sending: false, startingNewSession: false, boundary: readBoundary(key) };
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
    newSession(boundary: ForemanBoundary, submitted: Draft) {
      try {
        localStorage.setItem(key, JSON.stringify({ resetAt: boundary.resetAt, inboxes: [...boundary.inboxes], messages: [...boundary.messages] }));
      } catch { /* Keep the new session in memory when storage is unavailable. */ }
      this.sent(submitted);
      update({ history: undefined, boundary });
    },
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
      draft = createDraft(scope);
      drafts.set(scope, draft);
    }
    return draft;
  };
}
