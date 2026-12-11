import { useCallback, useRef, useState } from 'react';

/**
 * One action a user can later undo or redo. Both sides must actually perform
 * the change (call the API) and resolve only once it is done; throw to report
 * failure (for example a conflict, or a status change that needs a signature).
 */
export interface UndoableAction {
  /** Shown in the Undo/Redo buttons' tooltips and in the toast, e.g. "Move SYS-0003". */
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

const MAX_HISTORY = 50;

/**
 * A plain undo/redo stack, scoped to this browser tab only (it is not saved,
 * shared with other people, or kept across a reload). Every change it undoes
 * or redoes still goes through the normal versioned API, so it is exactly as
 * safe as making the change by hand: it gets its own version and audit entry,
 * and can conflict with someone else's edit in the usual way.
 */
export function useUndoRedo() {
  const undoStack = useRef<UndoableAction[]>([]);
  const redoStack = useRef<UndoableAction[]>([]);
  const busy = useRef(false);
  const [, forceRender] = useState(0);
  const sync = () => forceRender((n) => n + 1);

  /** Call once an action you performed has succeeded, so it can later be undone. */
  const record = useCallback((action: UndoableAction) => {
    undoStack.current.push(action);
    if (undoStack.current.length > MAX_HISTORY) undoStack.current.shift();
    redoStack.current = []; // a fresh action makes anything that was undone un-redoable
    sync();
  }, []);

  const undo = useCallback(async (): Promise<string | null> => {
    if (busy.current || undoStack.current.length === 0) return null;
    busy.current = true;
    const action = undoStack.current.pop()!;
    sync();
    try {
      await action.undo();
      redoStack.current.push(action);
      return action.label;
    } catch (e) {
      undoStack.current.push(action); // nothing changed, so it can still be undone (or retried)
      throw e;
    } finally {
      busy.current = false;
      sync();
    }
  }, []);

  const redo = useCallback(async (): Promise<string | null> => {
    if (busy.current || redoStack.current.length === 0) return null;
    busy.current = true;
    const action = redoStack.current.pop()!;
    sync();
    try {
      await action.redo();
      undoStack.current.push(action);
      return action.label;
    } catch (e) {
      redoStack.current.push(action);
      throw e;
    } finally {
      busy.current = false;
      sync();
    }
  }, []);

  const clear = useCallback(() => {
    undoStack.current = [];
    redoStack.current = [];
    sync();
  }, []);

  return {
    record,
    undo,
    redo,
    clear,
    canUndo: undoStack.current.length > 0,
    canRedo: redoStack.current.length > 0,
    undoLabel: undoStack.current.at(-1)?.label ?? null,
    redoLabel: redoStack.current.at(-1)?.label ?? null,
  };
}
