import React, { useState, useMemo } from 'react';
import { TimeEntry } from '@/types';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from '@/components/ui/use-toast';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  CheckCircle,
  XCircle,
  Edit,
  Archive,
  Trash2,
  Search,
  CheckCheck,
  ExternalLink,
  Send,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatDateTime, formatDuration } from '@/utils/dateUtils';
import {
  TimeEntryWithMachine,
  getStatusLabel,
  getStatusVariant,
  saveTimeEntry,
  deleteTimeEntry,
  archiveTimeEntry,
  approveTimeEntryOnApi,
  rejectTimeEntryOnApi,
  batchApproveTimeEntriesOnApi,
  archiveTimeEntryOnApi,
  deleteTimeEntryOnApi,
  patchTimeEntryOnApi,
  submitTimeEntryOnApi,
  adminPatchTimeEntryOnApi,
  isTimeEntryAwaitingLeaderApproval,
  technicianCanEditTimeEntry,
  canSubmitTimeEntry,
} from '@/utils/timeEntryUtils';
import { isApiConfigured } from '@/lib/apiClient';
import { useInventory } from '@/hooks/useInventory';
import { restoreInventoryForDeletedTimeEntry } from '@/utils/inventoryPartUsage';
import TimeEntryEditDialog from './TimeEntryEditDialog';

interface TimeEntryManagerProps {
  entries: TimeEntryWithMachine[];
  onRefresh: () => void;
}

type StatusFilter = 'all' | 'completed' | 'draft' | 'approved' | 'rejected';

const TimeEntryManager: React.FC<TimeEntryManagerProps> = ({ entries, onRefresh }) => {
  const { user, hasPermission } = useAuth();
  const { changeQuantity } = useInventory();
  const apiMode = isApiConfigured();
  const isLeaderOrAdmin = hasPermission('admin') || hasPermission('leader');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [employeeFilter, setEmployeeFilter] = useState('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editingEntry, setEditingEntry] = useState<TimeEntryWithMachine | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TimeEntryWithMachine | null>(null);

  const employees = useMemo(() => {
    const map = new Map<string, string>();
    entries.forEach((e) => map.set(e.userId, e.userName));
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [entries]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    return entries.filter((e) => {
      if (e.status === 'active') return false;
      if (statusFilter !== 'all' && e.status !== statusFilter) return false;
      if (employeeFilter !== 'all' && e.userId !== employeeFilter) return false;
      if (!q) return true;
      return (
        e.userName.toLowerCase().includes(q) ||
        e.machineName.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        formatDateTime(e.startTime).toLowerCase().includes(q)
      );
    });
  }, [entries, search, statusFilter, employeeFilter]);

  const pendingCount = entries.filter((e) => isTimeEntryAwaitingLeaderApproval(e)).length;

  const canEditEntry = (entry: TimeEntry) => {
    if (!user) return false;
    if (!apiMode) {
      if (isLeaderOrAdmin) return true;
      return entry.userId === user.id;
    }
    if (technicianCanEditTimeEntry(entry, user.id)) return true;
    return hasPermission('admin');
  };

  const usesAdminSave = (entry: TimeEntry) =>
    apiMode &&
    hasPermission('admin') &&
    (entry.userId !== user?.id || !technicianCanEditTimeEntry(entry, user.id));

  const canApprove = (entry: TimeEntry) =>
    isLeaderOrAdmin && isTimeEntryAwaitingLeaderApproval(entry);

  const handleSubmit = async (entry: TimeEntryWithMachine) => {
    if (!user || !canSubmitTimeEntry(entry, user.id)) return;
    try {
      await submitTimeEntryOnApi(entry.id);
      onRefresh();
      toast({ title: 'Indsendt', description: 'Tidsregistreringen er sendt til godkendelse.' });
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Indsendelse fejlede',
        description: error instanceof Error ? error.message : 'Serveren gemte ikke indsendelsen.',
      });
    }
  };

  const handleApprove = async (entry: TimeEntryWithMachine) => {
    if (!user) return;
    if (apiMode) {
      try {
        await approveTimeEntryOnApi(entry.id);
        onRefresh();
        toast({ title: 'Godkendt', description: `Tid for ${entry.userName} er godkendt.` });
      } catch (error) {
        toast({
          variant: 'destructive',
          title: 'Godkendelse fejlede',
          description: error instanceof Error ? error.message : 'Serveren gemte ikke godkendelsen.',
        });
      }
      return;
    }
    const updated: TimeEntry = {
      ...entry,
      status: 'approved',
      approvedBy: user.name,
      approvedAt: new Date().toISOString(),
    };
    saveTimeEntry(updated);
    onRefresh();
    toast({ title: 'Godkendt', description: `Tid for ${entry.userName} er godkendt.` });
  };

  const handleReject = async (entry: TimeEntryWithMachine) => {
    if (!user) return;
    if (apiMode) {
      try {
        await rejectTimeEntryOnApi(entry.id, 'Afvist fra oversigten');
        onRefresh();
        toast({ title: 'Afvist', description: `Tid for ${entry.userName} er afvist.` });
      } catch (error) {
        toast({
          variant: 'destructive',
          title: 'Afvisning fejlede',
          description: error instanceof Error ? error.message : 'Serveren gemte ikke afvisningen.',
        });
      }
      return;
    }
    const updated: TimeEntry = {
      ...entry,
      status: 'rejected',
      approvedBy: user.name,
      approvedAt: new Date().toISOString(),
    };
    saveTimeEntry(updated);
    onRefresh();
    toast({ title: 'Afvist', description: `Tid for ${entry.userName} er afvist.` });
  };

  const handleBatchApprove = async () => {
    if (!user) return;
    const toApprove = filtered.filter(
      (e) => selectedIds.has(e.id) && isTimeEntryAwaitingLeaderApproval(e)
    );
    if (apiMode) {
      try {
        const result = await batchApproveTimeEntriesOnApi(toApprove.map((e) => e.id));
        setSelectedIds(new Set());
        onRefresh();
        const approvedCount = result.approved?.length ?? 0;
        if (approvedCount === 0) {
          toast({
            variant: 'destructive',
            title: 'Batch godkendelse fejlede',
            description: 'Ingen registreringer blev godkendt på serveren.',
          });
          return;
        }
        toast({
          title: 'Batch godkendt',
          description: `${approvedCount} registreringer er godkendt.`,
        });
      } catch (error) {
        toast({
          variant: 'destructive',
          title: 'Batch godkendelse fejlede',
          description: error instanceof Error ? error.message : 'Serveren gemte ikke godkendelserne.',
        });
      }
      return;
    }
    toApprove.forEach((entry) => {
      saveTimeEntry({
        ...entry,
        status: 'approved',
        approvedBy: user.name,
        approvedAt: new Date().toISOString(),
      });
    });
    setSelectedIds(new Set());
    onRefresh();
    toast({
      title: 'Batch godkendt',
      description: `${toApprove.length} registreringer er godkendt.`,
    });
  };

  const handleArchive = async (entry: TimeEntryWithMachine) => {
    if (!user) return;
    if (apiMode) {
      try {
        await archiveTimeEntryOnApi(entry.id);
        onRefresh();
        toast({ title: 'Arkiveret', description: 'Tidsregistreringen er flyttet til arkiv.' });
      } catch (error) {
        toast({
          variant: 'destructive',
          title: 'Arkivering fejlede',
          description: error instanceof Error ? error.message : 'Serveren gemte ikke arkiveringen.',
        });
      }
      return;
    }
    archiveTimeEntry(entry, user.name);
    onRefresh();
    toast({ title: 'Arkiveret', description: 'Tidsregistreringen er flyttet til arkiv.' });
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;

    if (!apiMode) {
      try {
        await restoreInventoryForDeletedTimeEntry(deleteTarget, changeQuantity);
      } catch (error) {
        console.error('Error restoring inventory:', error);
        toast({
          variant: 'destructive',
          title: 'Lagerfejl',
          description: 'Kunne ikke tilbageføre reservedele til lageret.',
        });
        return;
      }
    }

    if (apiMode) {
      try {
        await deleteTimeEntryOnApi(deleteTarget.id);
        setDeleteTarget(null);
        onRefresh();
        toast({ title: 'Slettet', description: 'Tidsregistreringen er slettet.' });
      } catch (error) {
        toast({
          variant: 'destructive',
          title: 'Sletning fejlede',
          description: error instanceof Error ? error.message : 'Serveren slettede ikke registreringen.',
        });
      }
      return;
    }

    deleteTimeEntry(deleteTarget.machineId, deleteTarget.id);
    setDeleteTarget(null);
    onRefresh();
    toast({ title: 'Slettet', description: 'Tidsregistreringen er slettet.' });
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    const pending = filtered.filter((e) => isTimeEntryAwaitingLeaderApproval(e));
    if (selectedIds.size === pending.length && pending.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(pending.map((e) => e.id)));
    }
  };

  const totalMinutes = filtered.reduce((sum, e) => sum + (e.duration || 0), 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">I alt (filter)</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{formatDuration(totalMinutes)}</p>
            <p className="text-xs text-muted-foreground">{filtered.length} registreringer</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Afventer godkendelse</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-amber-600">{pendingCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Godkendt</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-green-600">
              {entries.filter((e) => e.status === 'approved').length}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Medarbejdere</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold">{employees.length}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <CardTitle>Tidsregistreringer</CardTitle>
              <CardDescription>
                Oversigt over alle registreringer – godkend, ret og arkivér her
              </CardDescription>
            </div>
            {isLeaderOrAdmin && selectedIds.size > 0 && (
              <Button size="sm" onClick={handleBatchApprove}>
                <CheckCheck className="h-4 w-4 mr-2" />
                Godkend valgte ({selectedIds.size})
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Søg medarbejder, maskine, beskrivelse..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
              />
            </div>
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
              <SelectTrigger className="w-full sm:w-[180px]">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Alle statusser</SelectItem>
                <SelectItem value="completed">Afventer godkendelse</SelectItem>
                <SelectItem value="draft">Kladde / ikke indsendt</SelectItem>
                <SelectItem value="approved">Godkendt</SelectItem>
                <SelectItem value="rejected">Afvist</SelectItem>
              </SelectContent>
            </Select>
            {isLeaderOrAdmin && (
              <Select value={employeeFilter} onValueChange={setEmployeeFilter}>
                <SelectTrigger className="w-full sm:w-[180px]">
                  <SelectValue placeholder="Medarbejder" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Alle medarbejdere</SelectItem>
                  {employees.map((emp) => (
                    <SelectItem key={emp.id} value={emp.id}>{emp.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {filtered.length === 0 ? (
            <p className="text-center text-muted-foreground py-8">
              Ingen tidsregistreringer matcher dit filter.
            </p>
          ) : (
            <div className="rounded-md border overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    {isLeaderOrAdmin && (
                      <TableHead className="w-10">
                        <Checkbox
                          checked={
                            filtered.filter((e) => isTimeEntryAwaitingLeaderApproval(e)).length > 0 &&
                            selectedIds.size === filtered.filter((e) => isTimeEntryAwaitingLeaderApproval(e)).length
                          }
                          onCheckedChange={toggleSelectAll}
                        />
                      </TableHead>
                    )}
                    <TableHead>Dato</TableHead>
                    <TableHead>Medarbejder</TableHead>
                    <TableHead>Maskine</TableHead>
                    <TableHead>Varighed</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Handlinger</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((entry) => (
                    <TableRow key={entry.id}>
                      {isLeaderOrAdmin && (
                        <TableCell>
                          {isTimeEntryAwaitingLeaderApproval(entry) && (
                            <Checkbox
                              checked={selectedIds.has(entry.id)}
                              onCheckedChange={() => toggleSelect(entry.id)}
                            />
                          )}
                        </TableCell>
                      )}
                      <TableCell className="whitespace-nowrap">
                        <div className="text-sm">{formatDateTime(entry.startTime)}</div>
                        {entry.endTime && (
                          <div className="text-xs text-muted-foreground">
                            til {formatDateTime(entry.endTime)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>{entry.userName}</TableCell>
                      <TableCell>
                        <Link
                          to={`/machine/${entry.machineId}`}
                          className="text-primary hover:underline inline-flex items-center gap-1"
                        >
                          {entry.machineName}
                          <ExternalLink className="h-3 w-3" />
                        </Link>
                      </TableCell>
                      <TableCell className="font-medium">
                        {entry.duration != null ? formatDuration(entry.duration) : '–'}
                      </TableCell>
                      <TableCell>
                        <Badge variant={getStatusVariant(entry.status)}>
                          {getStatusLabel(entry.status)}
                        </Badge>
                        {entry.status === 'approved' && (entry.hourlyRateInternal != null || entry.hourlyRateCustomer != null) && (
                          <div className="mt-1 text-xs text-muted-foreground">
                            {entry.hourlyRateInternal != null && <div>Kostpris: {entry.hourlyRateInternal}</div>}
                            {entry.hourlyRateCustomer != null && <div>Salgspris: {entry.hourlyRateCustomer}</div>}
                          </div>
                        )}
                        {entry.invoices && entry.invoices.filter((row) => !row.releasedAt).length > 0 && (
                          <div className="mt-1 text-xs text-muted-foreground">
                            Faktura:{' '}
                            {entry.invoices
                              .filter((row) => !row.releasedAt)
                              .map((row) => row.invoiceNumber || row.invoiceId)
                              .join(', ')}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          {user && canSubmitTimeEntry(entry, user.id) && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => handleSubmit(entry)}
                              title={entry.approvalStatus === 'correction_requested' ? 'Send igen' : 'Indsend'}
                            >
                              <Send className="h-4 w-4 text-primary" />
                            </Button>
                          )}
                          {canApprove(entry) && (
                            <>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                onClick={() => handleApprove(entry)}
                                title="Godkend"
                              >
                                <CheckCircle className="h-4 w-4 text-green-600" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8"
                                onClick={() => handleReject(entry)}
                                title="Afvis"
                              >
                                <XCircle className="h-4 w-4 text-red-600" />
                              </Button>
                            </>
                          )}
                          {canEditEntry(entry) && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => setEditingEntry(entry)}
                              title="Rediger"
                            >
                              <Edit className="h-4 w-4" />
                            </Button>
                          )}
                          {(entry.status === 'approved' || entry.status === 'rejected') && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => handleArchive(entry)}
                              title="Arkivér"
                            >
                              <Archive className="h-4 w-4" />
                            </Button>
                          )}
                          {(apiMode
                            ? technicianCanEditTimeEntry(entry, user?.id || '')
                            : canEditEntry(entry)) && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => setDeleteTarget(entry)}
                              title="Slet"
                            >
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <TimeEntryEditDialog
        entry={editingEntry}
        open={!!editingEntry}
        onOpenChange={(open) => !open && setEditingEntry(null)}
        onSave={async (updated) => {
          if (apiMode && editingEntry) {
            try {
              const fields = {
                description: updated.description,
                technicianNotes: updated.notes,
                startTime: updated.startTime,
                ...(updated.endTime ? { endTime: updated.endTime } : {}),
              };
              if (usesAdminSave(editingEntry)) {
                const reason = window.prompt('Angiv begrundelse for admin-rettelse:');
                if (!reason?.trim()) {
                  toast({
                    variant: 'destructive',
                    title: 'Ingen begrundelse',
                    description: 'Admin-rettelse kræver en begrundelse.',
                  });
                  return;
                }
                await adminPatchTimeEntryOnApi(updated.id, { reason: reason.trim(), ...fields });
              } else {
                await patchTimeEntryOnApi(updated.id, fields);
              }
              onRefresh();
              toast({ title: 'Opdateret', description: 'Tidsregistreringen er gemt.' });
            } catch (error) {
              toast({
                variant: 'destructive',
                title: 'Gemning fejlede',
                description: error instanceof Error ? error.message : 'Serveren gemte ikke ændringen.',
              });
            }
            return;
          }
          saveTimeEntry(updated);
          onRefresh();
          toast({ title: 'Opdateret', description: 'Tidsregistreringen er gemt.' });
        }}
        canEditHours={editingEntry ? canEditEntry(editingEntry) : false}
        machineName={editingEntry?.machineName}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Slet tidsregistrering?</AlertDialogTitle>
            <AlertDialogDescription>
              Denne handling kan ikke fortrydes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuller</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground">
              Slet
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default TimeEntryManager;
