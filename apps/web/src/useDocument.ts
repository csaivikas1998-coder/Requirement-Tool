import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BatchUpdateArtifactsInput, DocumentRowView, ItemTypeView, Placement, Priority, ProjectView, RichTextDoc, UpdateArtifactInput } from '@rm/domain';
import { api } from './api';
import { toast } from './components/Toast';
import { useUndoRedo } from './useUndoRedo';

/**
 * Shared state for the document and grid views. Both read the same tree query
 * and write through the same mutations, so they always show the same data.
 */
export function useDocument(project: ProjectView, docId: string) {
  const qc = useQueryClient();
  const P = project.key;
  const tree = useQuery({ queryKey: ['tree', P, docId], queryFn: () => api.tree(P, docId) });
  const itemTypes = useQuery({ queryKey: ['itemTypes', P], queryFn: () => api.itemTypes(P) });
  const refresh = () => qc.invalidateQueries({ queryKey: ['tree', P, docId] });
  const docVersion = () => tree.data?.document.versionNumber ?? 0;
  // A ref, not the plain value above: an undo/redo action can run long after the
  // render that created it, and must still see the *current* document version,
  // not the one that was live when the user made the original move.
  const docVersionRef = useRef(docVersion());
  docVersionRef.current = docVersion();
  const rowsRef = useRef<DocumentRowView[]>([]);

  const updateArtifact = useMutation({
    mutationFn: ({ row, patch }: { row: DocumentRowView; patch: UpdateArtifactInput }) =>
      api.updateArtifact(P, row.artifact.key, row.artifact.versionNumber, patch),
    onSettled: (a) => {
      void refresh();
      if (a) void qc.invalidateQueries({ queryKey: ['artifact', P, a.key] });
      // A semantic edit can make links suspect anywhere in the project.
      for (const k of ['artifactLinks', 'links', 'impact', 'coverage', 'matrix']) void qc.invalidateQueries({ queryKey: [k, P] });
    },
  });

  /** Grid fill and paste: many rows in one all-or-nothing request. */
  const batchUpdate = useMutation({
    mutationFn: (input: BatchUpdateArtifactsInput) => api.batchUpdate(P, input),
    onSettled: () => {
      void refresh();
      for (const k of ['artifact', 'artifacts', 'artifactLinks', 'links', 'impact', 'coverage', 'matrix']) void qc.invalidateQueries({ queryKey: [k, P] });
    },
  });

  const addNode = useMutation({
    mutationFn: ({ placement, itemType, title, content, priority, artifactKey }: { placement: Placement; itemType?: string; title?: string; content?: RichTextDoc; priority?: Priority | null; artifactKey?: string }) =>
      api.addNode(P, docId, docVersionRef.current, placement, itemType ? { itemType, title: title ?? 'New item', content, priority: priority ?? undefined } : undefined, artifactKey),
    onSettled: () => {
      void refresh();
      // The next free ID per type is shown in the add form.
      void qc.invalidateQueries({ queryKey: ['itemTypes', P] });
    },
  });

  const moveNode = useMutation({
    mutationFn: ({ row, placement }: { row: DocumentRowView; placement: Placement }) => api.moveNode(P, docId, row.nodeId, docVersionRef.current, placement),
    onSettled: () => void refresh(),
  });

  const removeNode = useMutation({
    mutationFn: ({ row, reason, deleteArtifacts }: { row: DocumentRowView; reason: string; deleteArtifacts: boolean }) =>
      api.removeNode(P, docId, row.nodeId, docVersionRef.current, reason, deleteArtifacts),
    onSettled: () => {
      void refresh();
      void qc.invalidateQueries({ queryKey: ['artifacts', P] });
    },
  });

  const rows = tree.data?.rows ?? [];
  rowsRef.current = rows;
  const getRow = (nodeId: string) => rowsRef.current.find((r) => r.nodeId === nodeId) ?? null;
  const typesByKey = new Map<string, ItemTypeView>((itemTypes.data ?? []).map((t) => [t.key, t]));

  /** Placements for the structural commands, computed from the current tree. */
  const siblingsOf = (row: DocumentRowView) => rows.filter((r) => r.parentNodeId === row.parentNodeId);
  const childrenOf = (nodeId: string) => rows.filter((r) => r.parentNodeId === nodeId);
  /** Where a row sits right now, in the same shape the move commands take. */
  const placementOf = (row: DocumentRowView): Placement => {
    const s = siblingsOf(row);
    const i = s.findIndex((r) => r.nodeId === row.nodeId);
    return { parentNodeId: row.parentNodeId, afterNodeId: i > 0 ? s[i - 1]!.nodeId : null };
  };
  const moves = {
    up(row: DocumentRowView): Placement | null {
      const s = siblingsOf(row);
      const i = s.findIndex((r) => r.nodeId === row.nodeId);
      if (i <= 0) return null;
      return { parentNodeId: row.parentNodeId, afterNodeId: i >= 2 ? s[i - 2]!.nodeId : null };
    },
    down(row: DocumentRowView): Placement | null {
      const s = siblingsOf(row);
      const i = s.findIndex((r) => r.nodeId === row.nodeId);
      if (i < 0 || i >= s.length - 1) return null;
      return { parentNodeId: row.parentNodeId, afterNodeId: s[i + 1]!.nodeId };
    },
    indent(row: DocumentRowView): Placement | null {
      const s = siblingsOf(row);
      const i = s.findIndex((r) => r.nodeId === row.nodeId);
      if (i <= 0) return null;
      const newParent = s[i - 1]!;
      const kids = childrenOf(newParent.nodeId);
      return { parentNodeId: newParent.nodeId, afterNodeId: kids.length ? kids[kids.length - 1]!.nodeId : null };
    },
    outdent(row: DocumentRowView): Placement | null {
      if (!row.parentNodeId) return null;
      const parent = rows.find((r) => r.nodeId === row.parentNodeId);
      if (!parent) return null;
      return { parentNodeId: parent.parentNodeId, afterNodeId: parent.nodeId };
    },
  };

  const can = {
    edit: project.myPermissions.includes('artifact.edit') && project.myPermissions.includes('document.edit'),
    editLocked: project.myPermissions.includes('artifact.edit_locked'),
    create: project.myPermissions.includes('artifact.create') && project.myPermissions.includes('document.edit'),
    deleteArtifacts: project.myPermissions.includes('artifact.delete'),
  };
  const canEditRow = (row: DocumentRowView) => project.myPermissions.includes('artifact.edit') && (!row.artifact.locked || can.editLocked);

  // --------------------------------------------------------------------
  // Undo / redo (Ctrl+Z / Ctrl+Y, or Cmd on a Mac). Scoped to this tab: it
  // covers moving an item (↑ ↓ → ←) and edits made from the document or
  // grid view, which is where a slip of the mouse or a wrong click costs
  // the most. Adding and removing items are not covered, since removing
  // one already asks for a reason and can permanently delete an artifact.
  const undoRedo = useUndoRedo();

  const moveNodeWithUndo = async (row: DocumentRowView, placement: Placement, label: string) => {
    const before = placementOf(row);
    await moveNode.mutateAsync({ row, placement });
    undoRedo.record({
      label,
      undo: async () => {
        const latest = getRow(row.nodeId);
        if (!latest) throw new Error(`${row.artifact.key} no longer exists.`);
        await moveNode.mutateAsync({ row: latest, placement: before });
      },
      redo: async () => {
        const latest = getRow(row.nodeId);
        if (!latest) throw new Error(`${row.artifact.key} no longer exists.`);
        await moveNode.mutateAsync({ row: latest, placement });
      },
    });
  };

  /** The opposite of `patch`, read from `row` before it is applied. */
  const inverseOf = (row: DocumentRowView, patch: UpdateArtifactInput): UpdateArtifactInput => {
    const inverse: UpdateArtifactInput = {};
    if (patch.title !== undefined) inverse.title = row.artifact.title;
    if (patch.content !== undefined) inverse.content = row.artifact.content;
    if (patch.status !== undefined) inverse.status = row.artifact.status;
    if (patch.priority !== undefined) inverse.priority = row.artifact.priority ?? null;
    if (patch.attributes) {
      inverse.attributes = Object.fromEntries(Object.keys(patch.attributes).map((k) => [k, row.artifact.attributes[k] ?? null]));
    }
    return inverse;
  };

  const updateArtifactWithUndo = async (row: DocumentRowView, patch: UpdateArtifactInput, label: string) => {
    const inverse = inverseOf(row, patch);
    const result = await updateArtifact.mutateAsync({ row, patch });
    undoRedo.record({
      label,
      undo: async () => {
        const latest = getRow(row.nodeId);
        if (!latest) throw new Error(`${row.artifact.key} no longer exists.`);
        await updateArtifact.mutateAsync({ row: latest, patch: { ...inverse, reason: `Undo: ${label}` } });
      },
      redo: async () => {
        const latest = getRow(row.nodeId);
        if (!latest) throw new Error(`${row.artifact.key} no longer exists.`);
        await updateArtifact.mutateAsync({ row: latest, patch });
      },
    });
    return result;
  };

  // A failed undo/redo is already reported by the global mutation error
  // handler (main.tsx), including the helpful message for a version
  // conflict, so there is nothing more to show here on failure.
  const undo = async () => {
    const label = await undoRedo.undo().catch(() => null);
    if (label) toast(`Undid: ${label}`);
  };
  const redo = async () => {
    const label = await undoRedo.redo().catch(() => null);
    if (label) toast(`Redid: ${label}`);
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      const t = e.target as HTMLElement | null;
      // Typing in a field (including the rich-text editor): let it keep its own undo.
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      if (key === 'y' || e.shiftKey) void redo();
      else void undo();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    project,
    tree,
    itemTypes,
    rows,
    typesByKey,
    updateArtifact,
    batchUpdate,
    addNode,
    moveNode,
    removeNode,
    moves,
    can,
    canEditRow,
    childrenOf,
    moveNodeWithUndo,
    updateArtifactWithUndo,
    undo,
    redo,
    canUndo: undoRedo.canUndo,
    canRedo: undoRedo.canRedo,
    undoLabel: undoRedo.undoLabel,
    redoLabel: undoRedo.redoLabel,
  };
}

export type DocumentState = ReturnType<typeof useDocument>;
