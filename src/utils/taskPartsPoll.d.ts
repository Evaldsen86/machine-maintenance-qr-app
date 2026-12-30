import type { Part } from '@/types';

export function shouldKeepLocalPartsOnPoll(
  localEntryId: string | null,
  polledEntryId: string | null
): boolean;

export function applyTaskPartsPoll(input: {
  localEntryId: string | null;
  localParts: Part[];
  localRevision: number;
  polledEntryId: string | null;
  polledParts: Part[];
  polledRevision: number;
}): { parts: Part[]; revision: number; patch: boolean };
