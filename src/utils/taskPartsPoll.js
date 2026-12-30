/**
 * A task time-entry poll must not replace parts the technician is already editing.
 * Replacing them would make the parts effect save the older server list under a newer revision.
 */
export function shouldKeepLocalPartsOnPoll(localEntryId, polledEntryId) {
  return Boolean(localEntryId) && localEntryId === polledEntryId;
}

export function applyTaskPartsPoll(input) {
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
