import { TimeEntry, TimeEntryPeriod, EmployeeTimeStats, EquipmentType, Part } from '@/types';
import { mockMachines } from '@/data/mockData';
import { isApiConfigured } from '@/lib/apiClient';
import { api } from '@/lib/publicQr';

const TIME_ENTRIES_PREFIX = 'time_entries_';

export const getTimeEntriesStorageKey = (machineId: string): string =>
  `${TIME_ENTRIES_PREFIX}${machineId}`;

export type ApiTimeEntryRow = {
  id: string;
  machineId?: string | null;
  taskId?: string | null;
  userId?: string;
  userName?: string | null;
  machineName?: string | null;
  startTime: string;
  endTime?: string | null;
  durationMinutes?: number | null;
  description?: string;
  technicianNotes?: string | null;
  status?: string;
  approvalStatus?: string;
  equipmentType?: string | null;
  archivedAt?: string | null;
  archivedBy?: string | null;
  hourlyRateInternal?: number | string | null;
  hourlyRateCustomer?: number | string | null;
  partsRevision?: number | null;
  invoices?: TimeEntry['invoices'];
  user?: { id?: string; fullName?: string };
  machine?: { id?: string; name?: string };
  parts?: Array<{
    id: string;
    inventoryPartId?: string | null;
    name: string;
    partNumber?: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
  }>;
};

/** Map legacy API fields to prototype UI status (incl. draft for stopped-but-not-submitted rows). */
export const mapLegacyApiStatusToUi = (
  status: string | undefined,
  endTime?: string | null,
  approvalStatus?: string | null
): TimeEntry['status'] => {
  const hasEnd = Boolean(endTime);
  const approval = approvalStatus || undefined;

  if (approval === 'approved' || status === 'approved') return 'approved';
  if (approval === 'rejected' || status === 'rejected') return 'rejected';
  if (approval === 'submitted' || status === 'submitted') return 'completed';
  if (approval === 'running' && !hasEnd) return 'active';
  if (approval === 'draft' || approval === 'correction_requested') {
    return hasEnd ? 'draft' : 'active';
  }
  if (status === 'active') return hasEnd ? 'draft' : 'active';
  if (status === 'draft' || status === 'correction_requested') return hasEnd ? 'draft' : 'active';
  if (status === 'archived') return 'approved';
  return 'draft';
};

export const isTimeEntryAwaitingLeaderApproval = (entry: Pick<TimeEntry, 'status' | 'approvalStatus'>): boolean => {
  if (entry.approvalStatus) return entry.approvalStatus === 'submitted';
  return entry.status === 'completed';
};

export const technicianCanEditTimeEntry = (
  entry: Pick<TimeEntry, 'userId' | 'status' | 'approvalStatus' | 'archived'>,
  userId: string
): boolean => {
  if (entry.archived) return false;
  if (entry.userId !== userId) return false;
  if (entry.approvalStatus) {
    return ['draft', 'running', 'correction_requested'].includes(entry.approvalStatus);
  }
  return entry.status === 'active';
};

export const canSubmitTimeEntry = (
  entry: Pick<TimeEntry, 'userId' | 'endTime' | 'duration' | 'approvalStatus'>,
  userId: string
): boolean => {
  if (entry.userId !== userId) return false;
  if (!entry.endTime) return false;
  const duration = entry.duration ?? 0;
  if (duration <= 0) return false;
  const approval = entry.approvalStatus;
  if (!approval) return false;
  return approval === 'draft' || approval === 'correction_requested';
};

/** Shared Danish status label for API rows and mapped UI entries. */
export const getTimeEntryDisplayStatusLabel = (row: {
  status?: string;
  endTime?: string | null;
  approvalStatus?: string | null;
}): string => getStatusLabel(mapLegacyApiStatusToUi(row.status, row.endTime, row.approvalStatus));

export const mapApiTimeEntryToUi = (
  row: ApiTimeEntryRow,
  fallbackMachineId?: string
): TimeEntryWithMachine => {
  const machineId = row.machineId || row.machine?.id || fallbackMachineId || '';
  const machineName = row.machineName || row.machine?.name || getMachineName(machineId);
  const partsUsed: Part[] | undefined = row.parts?.length
    ? row.parts.map((p) => ({
        id: p.id,
        inventoryPartId: p.inventoryPartId || undefined,
        name: p.name,
        partNumber: p.partNumber || '',
        quantity: p.quantity,
        unitPrice: p.unitPrice,
        totalPrice: p.totalPrice,
      }))
    : undefined;

  return {
    id: row.id,
    machineId,
    taskId: row.taskId || undefined,
    userId: row.userId || row.user?.id || '',
    userName: row.userName || row.user?.fullName || '',
    startTime: row.startTime,
    endTime: row.endTime || undefined,
    duration: row.durationMinutes ?? undefined,
    description: row.description || '',
    notes: row.technicianNotes || undefined,
    status: mapLegacyApiStatusToUi(row.status, row.endTime, row.approvalStatus),
    approvalStatus: row.approvalStatus || undefined,
    equipmentType: (row.equipmentType as EquipmentType) || 'truck',
    partsUsed,
    partsRevision: row.partsRevision == null ? undefined : Number(row.partsRevision),
    archived: Boolean(row.archivedAt) || row.status === 'archived',
    archivedAt: row.archivedAt || undefined,
    archivedBy: row.archivedBy || undefined,
    machineName,
    hourlyRateInternal: row.hourlyRateInternal == null || row.hourlyRateInternal === '' ? undefined : Number(row.hourlyRateInternal),
    hourlyRateCustomer: row.hourlyRateCustomer == null || row.hourlyRateCustomer === '' ? undefined : Number(row.hourlyRateCustomer),
    invoices: row.invoices,
  };
};

/** Danish label for machine history lists (aligns stopped drafts with overview). */
export const getApiTimeEntryHistoryStatusLabel = (row: {
  status?: string;
  endTime?: string | null;
  approvalStatus?: string | null;
}): string => getTimeEntryDisplayStatusLabel(row);

export const fetchOverviewTimeEntries = async (): Promise<TimeEntryWithMachine[]> => {
  const rows = await api<ApiTimeEntryRow[]>('/time-entries');
  return rows.map((row) => mapApiTimeEntryToUi(row));
};

export const fetchArchivedTimeEntriesFromApi = async (): Promise<TimeEntryWithMachine[]> => {
  const rows = await api<ApiTimeEntryRow[]>('/time-entries?archivedOnly=true');
  return rows.map((row) => mapApiTimeEntryToUi(row));
};

export const approveTimeEntryOnApi = (id: string, leaderNotes?: string) =>
  api<ApiTimeEntryRow>(`/time-entries/${id}/approve`, 'POST', leaderNotes ? { leaderNotes } : {});

export const rejectTimeEntryOnApi = (id: string, leaderNotes: string) =>
  api<ApiTimeEntryRow>(`/time-entries/${id}/reject`, 'POST', { leaderNotes });

export const batchApproveTimeEntriesOnApi = (ids: string[]) =>
  api<{ approved: ApiTimeEntryRow[]; errors: { id: string; message: string }[] }>(
    '/time-entries/batch-approve',
    'POST',
    { ids }
  );

export const archiveTimeEntryOnApi = (id: string) =>
  api<ApiTimeEntryRow>(`/time-entries/${id}/archive`, 'POST', {});

export const unarchiveTimeEntryOnApi = (id: string) =>
  api<ApiTimeEntryRow>(`/time-entries/${id}/unarchive`, 'POST', {});

export const deleteTimeEntryOnApi = (id: string) =>
  api<{ id: string; deleted: boolean }>(`/time-entries/${id}`, 'DELETE');

export const patchTimeEntryOnApi = (
  id: string,
  body: Record<string, unknown>
) => api<ApiTimeEntryRow>(`/time-entries/${id}`, 'PATCH', body);

export const submitTimeEntryOnApi = (id: string) =>
  api<ApiTimeEntryRow>(`/time-entries/${id}/submit`, 'POST', {});

export const adminPatchTimeEntryOnApi = (
  id: string,
  body: { reason: string } & Record<string, unknown>
) => api<ApiTimeEntryRow>(`/time-entries/${id}/admin`, 'PATCH', body);

export const createManualTimeEntryOnApi = (body: Record<string, unknown>) =>
  api<ApiTimeEntryRow>('/time-entries', 'POST', body);

export const loadAllTimeEntriesAsync = async (
  includeArchived = false
): Promise<TimeEntryWithMachine[]> => {
  if (isApiConfigured()) {
    if (includeArchived) {
      const [active, archived] = await Promise.all([
        api<ApiTimeEntryRow[]>('/time-entries'),
        api<ApiTimeEntryRow[]>('/time-entries?archivedOnly=true'),
      ]);
      return [...active, ...archived].map((row) => mapApiTimeEntryToUi(row));
    }
    return fetchOverviewTimeEntries();
  }
  return loadAllTimeEntries(includeArchived);
};

export const loadTimeEntriesForMachine = (machineId: string): TimeEntry[] => {
  try {
    return JSON.parse(localStorage.getItem(getTimeEntriesStorageKey(machineId)) || '[]') as TimeEntry[];
  } catch {
    return [];
  }
};

export const saveTimeEntriesForMachine = (machineId: string, entries: TimeEntry[]): void => {
  localStorage.setItem(getTimeEntriesStorageKey(machineId), JSON.stringify(entries));
};

/** Completed/approved/rejected entries may have deducted inventory for partsUsed. */
export const shouldRestoreInventoryOnDelete = (entry: TimeEntry): boolean =>
  entry.status !== 'active' && (entry.partsUsed?.some((p) => p.inventoryPartId) ?? false);

export interface TimeEntryWithMachine extends TimeEntry {
  machineName: string;
}

export const getMachineName = (machineId: string): string => {
  try {
    const stored = localStorage.getItem('dashboard_machines');
    const machines = stored ? JSON.parse(stored) : mockMachines;
    const machine = machines.find((m: { id: string }) => m.id === machineId);
    return machine?.name || machineId;
  } catch {
    return machineId;
  }
};

export const loadAllTimeEntries = (includeArchived = false): TimeEntryWithMachine[] => {
  const allEntries: TimeEntryWithMachine[] = [];

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(TIME_ENTRIES_PREFIX)) continue;

      const machineId = key.replace(TIME_ENTRIES_PREFIX, '');
      const entries = JSON.parse(localStorage.getItem(key) || '[]') as TimeEntry[];
      const machineName = getMachineName(machineId);

      entries.forEach((entry) => {
        if (!includeArchived && entry.archived) return;
        allEntries.push({ ...entry, machineName });
      });
    }
  } catch (error) {
    console.error('Error loading time entries:', error);
  }

  return allEntries.sort(
    (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
  );
};

export const loadArchivedTimeEntries = (): TimeEntryWithMachine[] => {
  return loadAllTimeEntries(true).filter((e) => e.archived);
};

export const saveTimeEntry = (entry: TimeEntry): void => {
  const key = `${TIME_ENTRIES_PREFIX}${entry.machineId}`;
  const existing = JSON.parse(localStorage.getItem(key) || '[]') as TimeEntry[];
  const index = existing.findIndex((e) => e.id === entry.id);
  const updated = index >= 0
    ? existing.map((e) => (e.id === entry.id ? entry : e))
    : [entry, ...existing];
  localStorage.setItem(key, JSON.stringify(updated));
};

export const deleteTimeEntry = (machineId: string, entryId: string): void => {
  const key = `${TIME_ENTRIES_PREFIX}${machineId}`;
  const existing = JSON.parse(localStorage.getItem(key) || '[]') as TimeEntry[];
  localStorage.setItem(key, JSON.stringify(existing.filter((e) => e.id !== entryId)));
};

export const archiveTimeEntry = (entry: TimeEntry, archivedBy: string): TimeEntry => {
  const archived: TimeEntry = {
    ...entry,
    archived: true,
    archivedAt: new Date().toISOString(),
    archivedBy,
  };
  saveTimeEntry(archived);
  return archived;
};

export const restoreTimeEntry = (entry: TimeEntry): TimeEntry => {
  const restored: TimeEntry = {
    ...entry,
    archived: false,
    archivedAt: undefined,
    archivedBy: undefined,
  };
  saveTimeEntry(restored);
  return restored;
};

export const getPeriodRange = (period: TimeEntryPeriod): { start: Date; end: Date } => {
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const start = new Date();

  if (period === 'week') {
    const day = start.getDay();
    const diff = day === 0 ? 6 : day - 1;
    start.setDate(start.getDate() - diff);
    start.setHours(0, 0, 0, 0);
  } else if (period === 'biweekly') {
    start.setDate(start.getDate() - 13);
    start.setHours(0, 0, 0, 0);
  } else {
    start.setDate(1);
    start.setHours(0, 0, 0, 0);
  }

  return { start, end };
};

export const getPeriodLabel = (period: TimeEntryPeriod): string => {
  switch (period) {
    case 'week': return 'Denne uge';
    case 'biweekly': return 'Seneste 14 dage';
    case 'month': return 'Denne måned';
  }
};

export const isEntryInPeriod = (entry: TimeEntry, period: TimeEntryPeriod): boolean => {
  const { start, end } = getPeriodRange(period);
  const entryDate = new Date(entry.startTime);
  return entryDate >= start && entryDate <= end;
};

export const calculateEmployeeStats = (
  entries: TimeEntryWithMachine[],
  userId: string,
  userName: string,
  role: string,
  period: TimeEntryPeriod
): EmployeeTimeStats => {
  const periodEntries = entries.filter(
    (e) => e.userId === userId && e.status !== 'active' && isEntryInPeriod(e, period)
  );

  const totalMinutes = periodEntries.reduce((sum, e) => sum + (e.duration || 0), 0);
  const approvedEntries = periodEntries.filter((e) => e.status === 'approved');
  const pendingEntries = periodEntries.filter((e) => isTimeEntryAwaitingLeaderApproval(e));
  const rejectedEntries = periodEntries.filter((e) => e.status === 'rejected');

  const approvedMinutes = approvedEntries.reduce((sum, e) => sum + (e.duration || 0), 0);
  const pendingMinutes = pendingEntries.reduce((sum, e) => sum + (e.duration || 0), 0);
  const rejectedMinutes = rejectedEntries.reduce((sum, e) => sum + (e.duration || 0), 0);

  const { start, end } = getPeriodRange(period);
  const days = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)));

  const machineMap = new Map<string, { machineId: string; machineName: string; minutes: number }>();
  periodEntries.forEach((e) => {
    const existing = machineMap.get(e.machineId);
    if (existing) {
      existing.minutes += e.duration || 0;
    } else {
      machineMap.set(e.machineId, {
        machineId: e.machineId,
        machineName: e.machineName,
        minutes: e.duration || 0,
      });
    }
  });

  return {
    userId,
    userName,
    role,
    totalMinutes,
    approvedMinutes,
    pendingMinutes,
    rejectedMinutes,
    entryCount: periodEntries.length,
    approvedCount: approvedEntries.length,
    pendingCount: pendingEntries.length,
    approvalRate: periodEntries.length > 0
      ? Math.round((approvedEntries.length / periodEntries.length) * 100)
      : 0,
    avgMinutesPerDay: Math.round(totalMinutes / days),
    machineBreakdown: Array.from(machineMap.values()).sort((a, b) => b.minutes - a.minutes),
  };
};

export const getStatusLabel = (status: TimeEntry['status']): string => {
  switch (status) {
    case 'active': return 'I gang';
    case 'draft': return 'Kladde';
    case 'completed': return 'Afventer godkendelse';
    case 'approved': return 'Godkendt';
    case 'rejected': return 'Afvist';
    default: return status;
  }
};

export const getStatusVariant = (
  status: TimeEntry['status']
): 'default' | 'secondary' | 'destructive' | 'outline' => {
  switch (status) {
    case 'active': return 'secondary';
    case 'draft': return 'outline';
    case 'completed': return 'outline';
    case 'approved': return 'default';
    case 'rejected': return 'destructive';
    default: return 'outline';
  }
};

export const toLocalDateValue = (isoString: string): string => {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const toLocalTimeValue = (isoString: string): string => {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
};

export const toISOFromLocal = (dateValue: string, timeValue: string): string | undefined => {
  if (!dateValue || !timeValue) return undefined;
  const [year, month, day] = dateValue.split('-').map(Number);
  const [hours, minutes] = timeValue.split(':').map(Number);
  if (!year || !month || !day || Number.isNaN(hours) || Number.isNaN(minutes)) return undefined;
  const localDate = new Date(year, month - 1, day, hours, minutes);
  if (Number.isNaN(localDate.getTime())) return undefined;
  return localDate.toISOString();
};
