import React, { useState, useEffect, useRef } from 'react';
import { Task, Machine, TimeEntry, Invoice, InvoiceItem, Part } from '@/types';
import { Badge } from '@/components/ui/badge';
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/use-toast";
import { useAuth } from '@/hooks/useAuth';
import { 
  Play, 
  Square, 
  CheckCircle, 
  Clock, 
  User,
  AlertTriangle,
  Circle,
  ArrowUp,
  ArrowDown,
  FileText,
  DollarSign,
  Users
} from 'lucide-react';
import { translateType } from '@/utils/equipmentTranslations';
import { getStatusDetails } from '@/utils/equipmentTranslations';
import { addDays, formatDateTime, formatDuration } from '@/utils/dateUtils';
import { useAssigneeName } from '@/hooks/useAssigneeName';
import { formatCurrency } from '@/utils/currencyUtils';
import InvoiceGenerator from '@/components/invoice/InvoiceGenerator';
import InvoicePreview from '@/components/invoice/InvoicePreview';
import { useInvoices } from '@/hooks/useInvoices';
import { useNavigate } from 'react-router-dom';
import { refuseUnsavedApiTaskWrite } from '@/lib/apiTaskWrite';
import { isApiConfigured } from '@/lib/apiClient';
import PartsManager from '@/components/machine/PartsManager';
import { useInventory } from '@/hooks/useInventory';
import {
  applyInventoryQuantityChanges,
  diffPartInventoryUsage,
} from '@/utils/inventoryPartUsage';
import {
  addAssigneeToTask,
  formatTaskAssignees,
  isTaskAssignedToCurrentUser,
  taskHasAssignees,
} from '@/utils/taskAssignees';
import { api } from '@/lib/publicQr';
import {
  mapApiTimeEntryToUi,
  patchTimeEntryOnApi,
  type ApiTimeEntryRow,
} from '@/utils/timeEntryUtils';
import { applyTaskPartsPoll } from '@/utils/taskPartsPoll';

interface TaskWorkflowProps {
  task: Task;
  machine: Machine;
  onTaskUpdate: (task: Task) => boolean | void | Promise<boolean | void>;
  onTimeEntryUpdate?: (entry: TimeEntry) => void;
}

const TaskWorkflow: React.FC<TaskWorkflowProps> = ({ 
  task, 
  machine, 
  onTaskUpdate,
  onTimeEntryUpdate 
}) => {
  const { user, hasPermission } = useAuth();
  const { addInvoice } = useInvoices();
  const navigate = useNavigate();
  const { changeQuantity } = useInventory();
  const [isWorking, setIsWorking] = useState(false);
  const [currentTimeEntry, setCurrentTimeEntry] = useState<TimeEntry | null>(null);
  const [activeTimeEntries, setActiveTimeEntries] = useState<TimeEntry[]>([]);
  const [showInvoiceDialog, setShowInvoiceDialog] = useState(false);
  const [hourlyRate, setHourlyRate] = useState(task.hourlyRate || 750);
  const [estimatedHours, setEstimatedHours] = useState(task.estimatedHours || 2);
  const [customerName, setCustomerName] = useState(task.customerName || '');
  const [timeEntries, setTimeEntries] = useState<TimeEntry[]>([]);
  const [partsUsed, setPartsUsed] = useState<Part[]>([]);
  const partsRevisionRef = useRef(0);
  const partsPatchChainRef = useRef(Promise.resolve());
  const partsPatchReadyRef = useRef(false);
  const stoppingPartsRef = useRef(false);
  const activeEntryIdRef = useRef<string | null>(null);
  const partsUsedRef = useRef<Part[]>([]);
  partsUsedRef.current = partsUsed;

  // Update state when task prop changes
  useEffect(() => {
    setHourlyRate(task.hourlyRate || 750);
    setEstimatedHours(task.estimatedHours || 2);
    setCustomerName(task.customerName || '');
  }, [task.hourlyRate, task.estimatedHours, task.customerName]);

  const taskEntryMatches = (entry: TimeEntry) =>
    entry.taskId === task.id ||
    entry.description.includes(task.title) ||
    entry.id === task.timeEntryId;

  const applyTaskEntries = (taskEntries: TimeEntry[]) => {
    setTimeEntries(taskEntries);
    const activeEntries = taskEntries.filter((entry: TimeEntry) => entry.status === 'active');
    setActiveTimeEntries(activeEntries);
    const myActiveEntry = activeEntries.find((entry: TimeEntry) => entry.userId === user?.id);
    if (myActiveEntry) {
      const nextParts = applyTaskPartsPoll({
        localEntryId: activeEntryIdRef.current,
        localParts: partsUsedRef.current,
        localRevision: partsRevisionRef.current,
        polledEntryId: myActiveEntry.id,
        polledParts: myActiveEntry.partsUsed || [],
        polledRevision: myActiveEntry.partsRevision || 0,
      });
      activeEntryIdRef.current = myActiveEntry.id;
      setCurrentTimeEntry(myActiveEntry);
      setIsWorking(true);
      if (nextParts.parts !== partsUsedRef.current) {
        setPartsUsed(nextParts.parts);
      }
    } else {
      activeEntryIdRef.current = null;
      setCurrentTimeEntry(null);
      setIsWorking(false);
    }
  };

  // Load time entries for this task
  useEffect(() => {
    const loadTimeEntries = async () => {
      if (isApiConfigured()) {
        try {
          const rows = await api<ApiTimeEntryRow[]>(
            `/tasks/${encodeURIComponent(task.id)}/time-entries`
          );
          const mapped = rows
            .map((row) => mapApiTimeEntryToUi(row, machine.id))
            .filter(taskEntryMatches);
          applyTaskEntries(mapped);
        } catch (error) {
          console.error('Error loading task time entries:', error);
        }
        return;
      }
      try {
        const storedEntries = localStorage.getItem(`time_entries_${machine.id}`);
        if (storedEntries) {
          const entries = JSON.parse(storedEntries);
          const taskEntries = entries.filter((entry: TimeEntry) => taskEntryMatches(entry));
          applyTaskEntries(taskEntries);
        }
      } catch (error) {
        console.error("Error loading time entries:", error);
      }
    };

    loadTimeEntries();

    const interval = setInterval(loadTimeEntries, isApiConfigured() ? 15_000 : 5000);
    return () => clearInterval(interval);
  }, [machine.id, task.id, task.timeEntryId, task.title, user?.id]);

  const canTakeTask = hasPermission('mechanic') || hasPermission('technician') || hasPermission('admin');
  const canApprove = hasPermission('admin');
  const isAssignedToMe = isTaskAssignedToCurrentUser(task, user);

  const startWorking = async () => {
    if (!user) {
      toast({
        variant: "destructive",
        title: "Fejl",
        description: "Du skal være logget ind for at starte arbejde.",
      });
      return;
    }

    if (task.status === 'pending' || task.status === 'ready-for-repair') {
      const updatedTask: Task = {
        ...task,
        status: 'in-progress'
      };
      if ((await onTaskUpdate(updatedTask)) === false) return;
    }

    if (isApiConfigured()) {
      try {
        const started = await api<ApiTimeEntryRow>('/time-entries/start', 'POST', {
          machineId: machine.id,
          taskId: task.id,
          equipmentType: task.equipmentType,
          description: `Arbejde på: ${task.title}`,
        });
        const mapped = mapApiTimeEntryToUi(started, machine.id);
        activeEntryIdRef.current = mapped.id;
        setCurrentTimeEntry(mapped);
        setIsWorking(true);
        setPartsUsed([]);
        applyTaskEntries([mapped, ...timeEntries.filter((e) => e.id !== mapped.id)]);
        toast({
          title: "Arbejde startet",
          description: `Du har nu startet arbejde på: ${task.title}`,
        });
      } catch (error) {
        toast({
          variant: 'destructive',
          title: 'Tiden blev ikke startet',
          description: error instanceof Error ? error.message : 'Serveren gemte ikke starten.',
        });
      }
      return;
    }

    const newTimeEntry: TimeEntry = {
      id: `time-${Date.now()}`,
      machineId: machine.id,
      userId: user.id,
      userName: user.name,
      startTime: new Date().toISOString(),
      description: `Arbejde på: ${task.title}`,
      status: 'active',
      equipmentType: task.equipmentType,
      partsUsed: []
    };

    activeEntryIdRef.current = newTimeEntry.id;
    setCurrentTimeEntry(newTimeEntry);
    setIsWorking(true);
    setPartsUsed([]);

    // Save time entry (multiple people can have active entries)
    const existingEntries = JSON.parse(localStorage.getItem(`time_entries_${machine.id}`) || '[]');
    const updatedEntries = [newTimeEntry, ...existingEntries];
    localStorage.setItem(`time_entries_${machine.id}`, JSON.stringify(updatedEntries));
    
    // Update active entries list
    const taskEntries = updatedEntries.filter((entry: TimeEntry) => 
      entry.description.includes(task.title) || entry.id === task.timeEntryId
    );
    const activeEntries = taskEntries.filter((entry: TimeEntry) => entry.status === 'active');
    setActiveTimeEntries(activeEntries);

    toast({
      title: "Arbejde startet",
      description: `Du har nu startet arbejde på: ${task.title}`,
    });
  };

  const stopWorking = async () => {
    if (!currentTimeEntry) return;

  if (isApiConfigured()) {
      try {
        stoppingPartsRef.current = true;
        await partsPatchChainRef.current;
        partsRevisionRef.current += 1;
        const stopped = await api<ApiTimeEntryRow>(
          `/time-entries/${currentTimeEntry.id}/stop`,
          'POST',
          {
            description: currentTimeEntry.description,
            technicianNotes: currentTimeEntry.notes,
            partsRevision: partsRevisionRef.current,
            parts: partsUsed.map((p) => ({
              inventoryPartId: p.inventoryPartId || null,
              name: p.name,
              partNumber: p.partNumber,
              quantity: p.quantity,
              unitPrice: p.unitPrice,
            })),
          }
        );
        const minutes = stopped.durationMinutes ?? 0;
        if (minutes > 0) {
          await api(`/time-entries/${currentTimeEntry.id}/submit`, 'POST', {});
        }
        activeEntryIdRef.current = null;
        setCurrentTimeEntry(null);
        setIsWorking(false);
        const updatedTask: Task = { ...task, status: 'completed' };
        if ((await onTaskUpdate(updatedTask)) === false) return;
        toast({
          title: 'Arbejde afsluttet',
          description:
            minutes > 0
              ? `Arbejde på ${task.title} er afsluttet. Tid: ${formatDuration(minutes)}`
              : `Arbejde på ${task.title} er stoppet, men tiden blev ikke indsendt (under ét minut).`,
        });
      } catch (error) {
        stoppingPartsRef.current = false;
        toast({
          variant: 'destructive',
          title: 'Tiden blev ikke gemt',
          description: error instanceof Error ? error.message : 'Serveren gemte ikke stopet.',
        });
      }
      return;
    }

    if (refuseUnsavedApiTaskWrite()) return;

    const endTime = new Date();
    const startTime = new Date(currentTimeEntry.startTime);
    const duration = Math.round((endTime.getTime() - startTime.getTime()) / (1000 * 60));

    const updatedTimeEntry: TimeEntry = {
      ...currentTimeEntry,
      endTime: endTime.toISOString(),
      duration,
      status: 'completed',
      partsUsed: partsUsed
    };

    try {
      await applyInventoryQuantityChanges(
        diffPartInventoryUsage([], partsUsed),
        changeQuantity
      );
    } catch (error) {
      console.error('Error updating inventory:', error);
      toast({
        variant: 'destructive',
        title: 'Lagerfejl',
        description: 'Kunne ikke opdatere lagerbeholdning for reservedele.',
      });
      return;
    }

    activeEntryIdRef.current = null;
    setCurrentTimeEntry(null);
    setIsWorking(false);

    // Update task
    const updatedTask: Task = {
      ...task,
      status: 'completed'
    };
    if ((await onTaskUpdate(updatedTask)) === false) return;

    // Save time entry
    const existingEntries = JSON.parse(localStorage.getItem(`time_entries_${machine.id}`) || '[]');
    const updatedEntries = existingEntries.map((entry: TimeEntry) => 
      entry.id === currentTimeEntry.id ? updatedTimeEntry : entry
    );
    localStorage.setItem(`time_entries_${machine.id}`, JSON.stringify(updatedEntries));
    
    // Update active entries list (remove this entry)
    const taskEntries = updatedEntries.filter((entry: TimeEntry) => 
      entry.description.includes(task.title) || entry.id === task.timeEntryId
    );
    const activeEntries = taskEntries.filter((entry: TimeEntry) => entry.status === 'active');
    setTimeEntries(taskEntries);
    setActiveTimeEntries(activeEntries);
    
    // If no one is working, set task back to pending
    if (activeEntries.length === 0 && task.status === 'in-progress') {
      const updatedTask: Task = {
        ...task,
        status: 'pending'
      };
      if ((await onTaskUpdate(updatedTask)) === false) return;
    }

    if (onTimeEntryUpdate) {
      onTimeEntryUpdate(updatedTimeEntry);
    }

    toast({
      title: "Arbejde afsluttet",
      description: `Arbejde på ${task.title} er afsluttet. Tid: ${formatDuration(duration)}`,
    });
  };

  useEffect(() => {
    partsPatchReadyRef.current = false;
    partsRevisionRef.current = Number(currentTimeEntry?.partsRevision) || 0;
    stoppingPartsRef.current = false;
    partsPatchChainRef.current = Promise.resolve();
  }, [currentTimeEntry?.id]);

  // Update parts in current time entry
  useEffect(() => {
    if (currentTimeEntry && isWorking && isApiConfigured()) {
      if (!partsPatchReadyRef.current) {
        partsPatchReadyRef.current = true;
        return;
      }
      if (stoppingPartsRef.current) return;
      partsRevisionRef.current += 1;
      const revision = partsRevisionRef.current;
      const entryId = currentTimeEntry.id;
      const parts = partsUsed.map((p) => ({
        inventoryPartId: p.inventoryPartId || null,
        name: p.name,
        partNumber: p.partNumber,
        quantity: p.quantity,
        unitPrice: p.unitPrice,
      }));
      partsPatchChainRef.current = partsPatchChainRef.current.then(async () => {
        if (stoppingPartsRef.current || revision !== partsRevisionRef.current) return;
        try {
          await patchTimeEntryOnApi(entryId, { parts, partsRevision: revision });
        } catch (error) {
          toast({
            variant: 'destructive',
            title: 'Reservedelene blev ikke gemt',
            description: error instanceof Error ? error.message : 'Serveren gemte ikke reservedelene.',
          });
        }
      });
      return;
    }
    if (currentTimeEntry && isWorking) {
      const existingEntries = JSON.parse(localStorage.getItem(`time_entries_${machine.id}`) || '[]');
      const updatedEntries = existingEntries.map((entry: TimeEntry) => 
        entry.id === currentTimeEntry.id ? { ...entry, partsUsed } : entry
      );
      localStorage.setItem(`time_entries_${machine.id}`, JSON.stringify(updatedEntries));
      
      setCurrentTimeEntry(prev => prev ? { ...prev, partsUsed } : null);
      
      // Update active entries list
      const activeEntries = updatedEntries.filter((entry: TimeEntry) => 
        entry.status === 'active' && 
        (entry.description.includes(task.title) || entry.id === task.timeEntryId)
      );
      setActiveTimeEntries(activeEntries);
    }
  }, [partsUsed, currentTimeEntry?.id, isWorking, machine.id, task.title, task.timeEntryId]);

  const approveTask = async () => {
    if (!user) return;

    const updatedTask: Task = {
      ...task,
      approvedBy: user.name,
      approvedAt: new Date().toISOString(),
      status: 'approved'
    };
    if ((await onTaskUpdate(updatedTask)) === false) return;

    toast({
      title: "Opgave godkendt",
      description: "Opgaven er godkendt og klar til fakturering.",
    });
  };

  const handleAssignToMe = async () => {
    const uid = user?.id || user?.name || '';
    const updated = addAssigneeToTask(task, uid);
    if (!updated) {
      toast({
        variant: 'destructive',
        title: 'Kan ikke tilføje',
        description: uid
          ? 'Du er allerede tildelt denne opgave.'
          : 'Du skal være logget ind.',
      });
      return;
    }
    const updatedTask: Task = {
      ...updated,
      status: task.status === 'in-progress' ? 'in-progress' : 'pending',
    };
    if ((await onTaskUpdate(updatedTask)) === false) return;

    toast({
      title: 'Opgave tildelt',
      description: `Du er tilføjet som tekniker på: ${task.title}`,
    });
  };

  const generateInvoice = async (invoice: Invoice) => {
    const saved = await addInvoice({
      ...invoice,
      taskId: task.id,
      machineId: machine.id,
    });
    const updatedTask: Task = {
      ...task,
      invoiceId: saved.id,
      status: 'invoiced'
    };
    if ((await onTaskUpdate(updatedTask)) === false) {
      throw new Error('Fakturaen blev oprettet, men opgaven blev ikke markeret som faktureret.');
    }

    setShowInvoiceDialog(false);
    toast({
      title: "Faktura genereret",
      description: "Fakturaen er gemt i arkivet og tilknyttet opgaven.",
    });
  };

  const getPriorityIcon = (priority: string) => {
    switch (priority) {
      case 'critical': return <AlertTriangle className="h-4 w-4 text-red-500" />;
      case 'high': return <ArrowUp className="h-4 w-4 text-orange-500" />;
      case 'medium': return <Circle className="h-4 w-4 text-yellow-500" />;
      case 'low': return <ArrowDown className="h-4 w-4 text-green-500" />;
      default: return <Circle className="h-4 w-4 text-yellow-500" />;
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'pending': return 'bg-yellow-100 text-yellow-800 border-yellow-200';
      case 'in-progress': return 'bg-blue-100 text-blue-800 border-blue-200';
      case 'completed': return 'bg-green-100 text-green-800 border-green-200';
      case 'approved': return 'bg-purple-100 text-purple-800 border-purple-200';
      case 'invoiced': return 'bg-gray-100 text-gray-800 border-gray-200';
      default: return 'bg-gray-100 text-gray-800 border-gray-200';
    }
  };

  const getUserName = useAssigneeName();

  const totalTime = timeEntries
    .filter(entry => entry.status === 'completed' || entry.status === 'approved')
    .reduce((sum, entry) => sum + (entry.duration || 0), 0);

  const actualCost = (totalTime / 60) * hourlyRate;

  const previewVatRate = 0;
  const completedEntries = timeEntries.filter(entry => entry.status === 'completed' || entry.status === 'approved');
  const previewItems = completedEntries.flatMap(entry => {
    const items: Part[] = entry.partsUsed || [];
    const invoiceItems: InvoiceItem[] = [];

    if (entry.duration) {
      const hours = entry.duration / 60;
      invoiceItems.push({
        id: `time-${entry.id}`,
        type: 'time',
        description: entry.description,
        quantity: hours,
        unitPrice: hourlyRate,
        totalPrice: hours * hourlyRate,
        timeEntryId: entry.id
      });
    }

    items.forEach(part => {
      invoiceItems.push({
        id: `part-${part.id}`,
        type: 'part',
        description: part.name,
        quantity: part.quantity,
        unitPrice: part.unitPrice,
        totalPrice: part.totalPrice,
        partId: part.id,
        inventoryPartId: part.inventoryPartId,
        timeEntryId: entry.id,
      });
    });

    return invoiceItems;
  });

  const previewSubtotal = previewItems.reduce((sum, item) => sum + item.totalPrice, 0);
  const previewVat = previewSubtotal * (previewVatRate / 100);
  const previewTotal = previewSubtotal;
  const showInvoicePreview =
    (task.status === 'completed' || task.status === 'approved' || task.status === 'invoiced') &&
    previewItems.length > 0;

  return (
    <Card className="border-l-4 border-l-blue-500">
      <CardHeader>
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            {getPriorityIcon(task.priority || 'medium')}
            <div>
              <CardTitle className="text-lg">{task.title}</CardTitle>
              <p className="text-sm text-muted-foreground">{task.description}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className={getStatusColor(task.status)}>
              {getStatusDetails(task.status).label}
            </Badge>
            <Badge variant="outline">
              {translateType(task.equipmentType)}
            </Badge>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Task Details */}
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <span className="text-muted-foreground">Deadline:</span>
            <div className="font-medium">{new Date(task.dueDate).toLocaleDateString('da-DK')}</div>
          </div>
          <div>
            <span className="text-muted-foreground">Tildelt til:</span>
            <div className="font-medium">
              {formatTaskAssignees(task, getUserName) || 'Ikke tildelt'}
            </div>
          </div>
          {task.estimatedHours && (
            <div>
              <span className="text-muted-foreground">Estimeret tid:</span>
              <div className="font-medium">{task.estimatedHours} timer</div>
            </div>
          )}
          {task.hourlyRate && (
            <div>
              <span className="text-muted-foreground">Timepris:</span>
              <div className="font-medium">{formatCurrency(task.hourlyRate)}</div>
            </div>
          )}
        </div>

        {/* Active Workers List - Show all people working on this task */}
        {activeTimeEntries.length > 0 && (
          <div className="bg-blue-50 p-4 rounded-lg border border-blue-200">
            <div className="flex items-center gap-2 mb-3">
              <Users className="h-4 w-4 text-blue-600" />
              <span className="font-medium text-blue-800">
                Arbejder nu ({activeTimeEntries.length})
              </span>
            </div>
            <div className="space-y-2">
              {activeTimeEntries.map((entry) => {
                const isMyEntry = entry.userId === user?.id;
                return (
                  <div 
                    key={entry.id}
                    className={`flex items-center justify-between p-2 rounded ${
                      isMyEntry ? 'bg-blue-100 border border-blue-300' : 'bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <User className="h-4 w-4 text-blue-600" />
                      <span className="text-sm font-medium">{entry.userName}</span>
                      {isMyEntry && (
                        <Badge variant="outline" className="text-xs">Dig</Badge>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-xs text-muted-foreground">
                        Startet: {formatDateTime(entry.startTime)}
                      </span>
                      {isMyEntry && (
                        <Button onClick={stopWorking} variant="destructive" size="sm">
                          <Square className="h-3 w-3 mr-1" />
                          Stop
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* My Time Tracking - Show when I'm working */}
        {isWorking && currentTimeEntry && (
          <div className="space-y-4">
            <div className="bg-green-50 p-4 rounded-lg border border-green-200">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-green-600" />
                  <span className="font-medium text-green-800">Dit arbejde</span>
                </div>
                <Button onClick={stopWorking} variant="destructive" size="sm">
                  <Square className="h-4 w-4 mr-2" />
                  Stop arbejde
                </Button>
              </div>
              <div className="text-sm text-green-700">
                Startet: {formatDateTime(currentTimeEntry.startTime)}
              </div>
            </div>
            
            {/* Parts Manager - Show when working */}
            {(hasPermission('mechanic') || hasPermission('technician') || hasPermission('admin') || hasPermission('blacksmith')) && (
              <PartsManager
                parts={partsUsed}
                onPartsChange={(nextParts) => {
                  partsUsedRef.current = nextParts;
                  setPartsUsed(nextParts);
                }}
                machineId={machine.id}
              />
            )}
          </div>
        )}

        {/* Time Summary */}
        {timeEntries.length > 0 && (
          <div className="bg-gray-50 p-4 rounded-lg">
            <h4 className="font-medium mb-2">Tidsregistrering</h4>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <span className="text-muted-foreground">Total tid:</span>
                <div className="font-medium">{formatDuration(totalTime)}</div>
              </div>
              <div>
                <span className="text-muted-foreground">Kostnad:</span>
                <div className="font-medium">{formatCurrency(actualCost)}</div>
              </div>
            </div>
          </div>
        )}

        {showInvoicePreview && (
          <InvoicePreview
            customerName={customerName || 'Kunde'}
            invoiceDate={new Date().toISOString()}
            dueDate={addDays(new Date(), 14).toISOString()}
            items={previewItems}
            subtotal={previewSubtotal}
            vat={previewVat}
            total={previewTotal}
            title="Fakturaforhåndsvisning"
            description="Vises når opgaven er færdig"
          />
        )}

        {/* Action Buttons */}
        <div className="flex gap-2">
          {/* Take Task Button - Show for ready-for-repair and pending */}
          {(task.status === 'ready-for-repair' || task.status === 'pending') && canTakeTask && !isAssignedToMe && (
            <Button onClick={handleAssignToMe} className="flex-1">
              <Users className="h-4 w-4 mr-2" />
              Tag ansvar for opgaven
            </Button>
          )}

          {/* Start Work Button - Allow multiple people to work on same task */}
          {(task.status === 'ready-for-repair' || task.status === 'pending') && canTakeTask && (isAssignedToMe || !taskHasAssignees(task) || canApprove) && !isWorking && (
            <Button onClick={startWorking} className="flex-1">
              <Play className="h-4 w-4 mr-2" />
              Start arbejde
            </Button>
          )}
          
          {/* Continue Work Button - If already working */}
          {task.status === 'in-progress' && canTakeTask && !isWorking && (
            <Button onClick={startWorking} className="flex-1" variant="outline">
              <Play className="h-4 w-4 mr-2" />
              Deltag i arbejdet
            </Button>
          )}

          {task.status === 'completed' && canApprove && !task.approvedBy && (
            <Button onClick={approveTask} className="flex-1">
              <CheckCircle className="h-4 w-4 mr-2" />
              Godkend opgave
            </Button>
          )}

          {task.status === 'approved' && canApprove && (
            <Button 
              onClick={() => setShowInvoiceDialog(true)} 
              className="flex-1"
            >
              <FileText className="h-4 w-4 mr-2" />
              Generer faktura
            </Button>
          )}

          {task.invoiceId && (
            <Button variant="outline" className="flex-1" onClick={() => navigate('/invoices')}>
              <DollarSign className="h-4 w-4 mr-2" />
              Faktura genereret
            </Button>
          )}
        </div>

        {/* Approval Info */}
        {task.approvedBy && (
          <div className="text-sm text-muted-foreground">
            Godkendt af {task.approvedBy} den {task.approvedAt && new Date(task.approvedAt).toLocaleDateString('da-DK')}
          </div>
        )}
      </CardContent>

      {/* Invoice Generation Dialog */}
      <Dialog open={showInvoiceDialog} onOpenChange={setShowInvoiceDialog}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Generer faktura for opgave</DialogTitle>
            <DialogDescription>
              Konfigurer fakturaindstillinger og generer faktura for {task.title}
            </DialogDescription>
          </DialogHeader>
          
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">Kunde</label>
                <Input
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Kundenavn"
                />
              </div>
              
              <div className="space-y-2">
                <label className="text-sm font-medium">Timepris</label>
                <Input
                  type="number"
                  value={hourlyRate}
                  onChange={(e) => setHourlyRate(parseFloat(e.target.value) || 0)}
                  placeholder="750"
                />
              </div>
              
              <div className="space-y-2">
                <label className="text-sm font-medium">Estimeret timer</label>
                <Input
                  type="number"
                  value={estimatedHours}
                  onChange={(e) => setEstimatedHours(parseFloat(e.target.value) || 0)}
                  placeholder="2"
                />
              </div>
            </div>

            <InvoiceGenerator
              timeEntries={timeEntries.filter(entry => entry.status === 'completed' || entry.status === 'approved')}
              customerId={task.customerId || 'default'}
              initialHourlyRate={hourlyRate}
              customerName={customerName || 'Kunde'}
              onInvoiceGenerated={generateInvoice}
            />
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
};

export default TaskWorkflow; 