import type { Part } from '@/types';

/**
 * A task time-entry poll must not replace parts the technician is already editing.
 * Replacing them would make the parts effect save the older server list under a newer revision.
 */
export function shouldKeepLocalPartsOnPoll(
  localEntryId: string | null,
  polledEntryId: string | null
): boolean {
  return Boolean(localEntryId) && localEntryId === polledEntryId;
}

export function applyTaskPartsPoll(input: {
  localEntryId: string | null;
  localParts: Part[];
  localRevision: number;
  polledEntryId: string | null;
  polledParts: Part[];
  polledRevision: number;
}): { parts: Part[]; revision: number; patch: boolean } {
  if (shouldKeepLocalPartsOnPoll(input.localEntryId, input.polledEntryId)) {
    return {
      parts: input.localParts,
      revision: input.localRevision,
      patch: false,
    };
  }
  return {
    parts: input.polledParts || [],
    revision: input.polledRevision || 0,
    patch: false,
  };
}
