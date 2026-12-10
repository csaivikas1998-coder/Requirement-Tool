import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BatchUpdateArtifactsInput, DocumentRowView, ItemTypeView, Placement, ProjectView, RichTextDoc, UpdateArtifactInput } from '@rm/domain';
import { api } from './api';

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
    mutationFn: ({ placement, itemType, title, content, artifactKey }: { placement: Placement; itemType?: string; title?: string; content?: RichTextDoc; artifactKey?: string }) =>
      api.addNode(P, docId, docVersion(), placement, itemType ? { itemType, title: title ?? 'New item', content } : undefined, artifactKey),
    onSettled: () => {
      void refresh();
      // The next free ID per type is shown in the add form.
      void qc.invalidateQueries({ queryKey: ['itemTypes', P] });
    },
  });

  const moveNode = useMutation({
    mutationFn: ({ row, placement }: { row: DocumentRowView; placement: Placement }) => api.moveNode(P, docId, row.nodeId, docVersion(), placement),
    onSettled: () => void refresh(),
  });

  const removeNode = useMutation({
    mutationFn: ({ row, reason, deleteArtifacts }: { row: DocumentRowView; reason: string; deleteArtifacts: boolean }) =>
      api.removeNode(P, docId, row.nodeId, docVersion(), reason, deleteArtifacts),
    onSettled: () => {
      void refresh();
      void qc.invalidateQueries({ queryKey: ['artifacts', P] });
    },
  });

  const rows = tree.data?.rows ?? [];
  const typesByKey = new Map<string, ItemTypeView>((itemTypes.data ?? []).map((t) => [t.key, t]));

  /** Placements for the structural commands, computed from the current tree. */
  const siblingsOf = (row: DocumentRowView) => rows.filter((r) => r.parentNodeId === row.parentNodeId);
  const childrenOf = (nodeId: string) => rows.filter((r) => r.parentNodeId === nodeId);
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

  return { project, tree, itemTypes, rows, typesByKey, updateArtifact, batchUpdate, addNode, moveNode, removeNode, moves, can, canEditRow, childrenOf };
}

export type DocumentState = ReturnType<typeof useDocument>;
