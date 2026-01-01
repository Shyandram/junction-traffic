// Command stack for the road builder: every edit is a function from document to document (builder-edit.js) that is run through
// execute(). The stack keeps the document before and after each command, so undo and redo are exact: undoing every command
// gives back the starting document, byte for byte. Depth is limited (design section 4.2: 200).
import { clone } from "./builder-model.js";

export const HISTORY_DEPTH = 200;

export function createHistory(initial, { depth = HISTORY_DEPTH, onChange = () => {} } = {}) {
  let doc = clone(initial);
  let past = []; // { label, before, after, key }
  let future = [];
  let openKey = null;

  const notify = () => onChange(doc);
  return {
    get doc() { return doc; },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get undoLabel() { return past.at(-1)?.label ?? null; },
    get redoLabel() { return future.at(-1)?.label ?? null; },
    get size() { return past.length; },

    // Runs `edit` (doc => result of an edit function, or a plain document). A failed edit changes nothing and is not recorded.
    // Commands with the same `merge` key in one gesture (a drag) collapse into one undo step; call seal() when the gesture ends.
    execute(label, edit, { merge = null } = {}) {
      const result = edit(doc);
      const next = result?.doc ?? result;
      if (result?.ok === false || !next) return result ?? { ok: false };
      if (JSON.stringify(next) === JSON.stringify(doc)) return { ok: true, doc, unchanged: true };
      const before = doc;
      doc = next;
      future = [];
      const last = past.at(-1);
      if (merge && last && last.key === merge && openKey === merge) last.after = doc;
      else {
        past.push({ label, before, after: doc, key: merge });
        if (past.length > depth) past = past.slice(past.length - depth);
      }
      openKey = merge;
      notify();
      return { ...(typeof result === "object" && result?.doc ? result : { ok: true }), doc };
    },
    seal() { openKey = null; },
    undo() {
      const step = past.pop();
      if (!step) return false;
      doc = step.before;
      future.push(step);
      openKey = null;
      notify();
      return step.label;
    },
    redo() {
      const step = future.pop();
      if (!step) return false;
      doc = step.after;
      past.push(step);
      openKey = null;
      notify();
      return step.label;
    },
    // Replaces the document without a history entry (loading a saved scenario); clears both stacks.
    reset(next) {
      doc = clone(next);
      past = [];
      future = [];
      openKey = null;
      notify();
    },
  };
}
