// Autosave for the road builder (design section 4.2): each edit is saved to the local studio service one second later, and an unsent
// draft is also kept in localStorage so a refresh gets it back. Timers, storage, clock and the save call are injected so the logic
// can be tested without a page.
export const AUTOSAVE_DELAY_MS = 1000;
export const DRAFT_KEY = "junction-studio.builder-draft";

export function createAutosave({ save, delayMs = AUTOSAVE_DELAY_MS, storage = null, key = DRAFT_KEY, now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), onStatus = () => {} } = {}) {
  let timer = null, pending = null, loop = null, status = "saved";
  const set = value => { if (status !== value) { status = value; onStatus(value); } };
  const store = value => { try { value === null ? storage?.removeItem(key) : storage?.setItem(key, JSON.stringify(value)); } catch { /* private window or full storage: the server copy still works */ } };

  // Sends the newest document; edits that arrive while a save runs are sent right after it (one save at a time).
  function start() {
    timer = null;
    if (loop) return loop;
    if (!pending) return Promise.resolve();
    loop = (async () => {
      while (pending) {
        const current = pending;
        pending = null;
        set("saving");
        try { await save(current.doc); } catch {
          pending ??= current; // the draft stays in localStorage; the next edit retries
          set("error");
          return;
        }
        if (!pending) { store(null); set("saved"); }
      }
    })().finally(() => { loop = null; });
    return loop;
  }

  return {
    get status() { return status; },
    // Call after every edit (and after undo and redo): the draft is stored now, the file is sent after the delay.
    schedule(doc) {
      pending = { doc };
      store({ doc, at: now(), saved: false });
      set("dirty");
      if (timer !== null) clearTimer(timer);
      timer = setTimer(start, delayMs);
    },
    // Sends right away (before running a simulation, or when the page is hidden).
    async flush() {
      if (timer !== null) { clearTimer(timer); timer = null; }
      await start();
      return status === "saved";
    },
    dispose() { if (timer !== null) clearTimer(timer); timer = null; },
  };
}

export function readDraft(storage, key = DRAFT_KEY) {
  try {
    const draft = JSON.parse(storage?.getItem(key) ?? "null");
    return draft && typeof draft === "object" && draft.doc && typeof draft.doc === "object" && draft.saved === false ? draft : null;
  } catch { return null; }
}

// What to open when the page loads: an unsent draft wins over the server's copy of the same scenario (it is newer by construction:
// it is removed once the server confirms the save). Otherwise the newest saved scenario, otherwise nothing.
export function pickRestore({ draft, saved }) {
  if (draft) return { source: "draft", doc: draft.doc };
  if (saved) return { source: "server", doc: saved };
  return { source: "none", doc: null };
}
