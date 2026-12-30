import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { toast } from "@/components/ui/use-toast";
import { 
  Dialog, 
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import MobileFriendlyViewer from '@/components/machine/MobileFriendlyViewer';
import { useIsMobile } from '@/hooks/use-mobile';

// Components
import MachineOverview from '@/components/MachineOverview';
import MachineDetailHeader from '@/components/machine/MachineDetailHeader';
import MachineDetailTabs from '@/components/machine/MachineDetailTabs';
import MachineOffersCard from '@/components/machine/MachineOffersCard';
import MachineInfoCards from '@/components/machine/MachineInfoCards';
import MachineNotFound from '@/components/machine/MachineNotFound';
import MachineEditForm from '@/components/machine/MachineEditForm';
import Machine3DViewer from '@/components/machine/Machine3DViewer';
import TimeTracking from '@/components/machine/TimeTracking';
import MachineTimeEntryHistory from '@/components/machine/MachineTimeEntryHistory';

// Data & Hooks
import { mockMachines } from '@/data/mockData';
import { useAuth } from '@/hooks/useAuth';
import { useMachines } from '@/hooks/useMachines';
import { isApiConfigured } from '@/lib/apiClient';
import { api } from '@/lib/publicQr';
import { ApiMachine, mapApiMachine, persistableMachinePatch } from '@/lib/mapApiMachine';
import PublicProfileEditor from '@/components/public-qr/PublicProfileEditor';
import QrCodeManagerCard from '@/components/public-qr/QrCodeManagerCard';
import { Document, Machine, OilType, ServiceRecord, Task, LubricationRecord, EquipmentType, MaintenanceSchedule, TimeEntry, PayrollEntry } from '@/types';
import { addDays, format } from 'date-fns';

const MachineDetail = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, user, hasPermission } = useAuth();
  const { getMachine, updateTask, addTask, updateMachine, deleteMachine, ready } = useMachines();
  const [selectedEquipmentType, setSelectedEquipmentType] = useState<string>('truck');
  const [machineDocuments, setMachineDocuments] = useState<Document[]>([]);
  const [machineOils, setMachineOils] = useState<OilType[]>([]);
  const [serviceHistoryState, setServiceHistoryState] = useState<ServiceRecord[]>([]);
  const [lubricationHistoryState, setLubricationHistoryState] = useState<LubricationRecord[]>([]);
  const [tasksState, setTasksState] = useState<Task[]>([]);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [machineState, setMachineState] = useState<Machine | undefined>(undefined);
  const [maintenanceSchedules, setMaintenanceSchedules] = useState<MaintenanceSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [show3DDialog, setShow3DDialog] = useState(false);
  const [processingAction, setProcessingAction] = useState(false);
  const [timeEntries, setTimeEntries] = useState<TimeEntry[]>([]);
  const [timeHistoryKey, setTimeHistoryKey] = useState(0);
  const apiRecordsUnavailable = isApiConfigured();
  
  const isMobile = useIsMobile();

  const refuseUnsavedApiWrite = () => {
    if (!apiRecordsUnavailable) return false;
    toast({
      variant: "destructive",
      title: "Registreringen blev ikke gemt",
      description: "Service, smøring, dokumenter og olier gemmes ikke på serveren endnu.",
    });
    return true;
  };

  useEffect(() => {
    const loadMachine = async () => {
      if (!ready) {
        setLoading(true);
        return;
      }
      setLoading(true);
      setNotFound(false);
      
      try {
        const url = new URL(window.location.href);
        const timestamp = url.searchParams.get('t');
        
        
        // Try to find the machine with the exact ID first
        let foundMachine = getMachine(id || '');

        if (isApiConfigured() && id) {
          try {
            foundMachine = mapApiMachine(await api<ApiMachine>(`/machines/${encodeURIComponent(id)}`));
          } catch {
            foundMachine = undefined;
          }
        }
        
        // If not found and we have a timestamp, try without it
        if (!foundMachine && timestamp) {
          const cleanId = (id || '').split('&t=')[0];
          foundMachine = getMachine(cleanId);
        }
        
        if (foundMachine) {
          console.log("Machine found:", foundMachine);
          if (foundMachine.models3D && foundMachine.models3D.length > 0) {
            console.log("3D models found on machine:", foundMachine.models3D.length);
          } else {
            console.log("No 3D models found directly on machine");
          }
          
          // Ensure all required fields for Machine type
          if (!('serialNumber' in foundMachine)) foundMachine.serialNumber = '';
          if (!('createdAt' in foundMachine)) (foundMachine as any).createdAt = '';
          if (!('updatedAt' in foundMachine)) (foundMachine as any).updatedAt = '';
          if (!foundMachine.images) {
            foundMachine.images = [];
          }
          
          setMachineState(foundMachine);
        } else {
          console.error("Machine not found with ID:", id);
          setNotFound(true);
          toast({
            variant: "destructive",
            title: "Maskine ikke fundet",
            description: `Kunne ikke finde maskinen med ID: ${id}`,
          });
        }
      } catch (error) {
        console.error("Error loading machine data:", error);
        setNotFound(true);
      } finally {
        setLoading(false);
      }
    };
    
    loadMachine();
  }, [id, isAuthenticated, ready, getMachine]);

  useEffect(() => {
    if (machineState) {
      if (machineState.equipment && machineState.equipment.length > 0) {
        setSelectedEquipmentType(machineState.equipment[0].type);
      }

      // Read from the stored machine so records added by users survive a reload.
      const type = selectedEquipmentType || machineState.equipment?.[0]?.type;
      setServiceHistoryState((machineState.serviceHistory || []).filter(r => r.equipmentType === type));
      setLubricationHistoryState((machineState.lubricationHistory || []).filter(r => r.equipmentType === type));
      setTasksState((machineState.tasks || []).filter(t => !type || t.equipmentType === type));
      
      if (machineState.maintenanceSchedules && machineState.maintenanceSchedules.length > 0) {
        setMaintenanceSchedules(machineState.maintenanceSchedules);
      } else if (apiRecordsUnavailable) {
        setMaintenanceSchedules([]);
      } else {
        const defaultSchedules: MaintenanceSchedule[] = [];
        
        machineState.equipment.forEach(equipment => {
          let interval = 'monthly';
          let days = 30;
          
          if (equipment.type === 'crane') {
            interval = 'biweekly';
            days = 14;
          } else if (equipment.type === 'truck') {
            interval = 'monthly';
            days = 30;
          } else if (equipment.type === 'winch') {
            interval = 'quarterly';
            days = 90;
          }
          
          const defaultSchedule: MaintenanceSchedule = {
            id: `schedule-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            equipmentType: equipment.type,
            taskDescription: `Regelmæssig vedligeholdelse af ${equipment.type}`,
            interval: interval as any,
            intervalUnit: 'days',
            customInterval: days,
            nextDue: addDays(new Date(), days).toISOString(),
          };
          
          defaultSchedules.push(defaultSchedule);
          
          const initialTask: Task = {
            id: `task-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
            title: `Vedligeholdelse af ${equipment.type}`,
            description: `Rutine vedligeholdelse af ${equipment.type}`,
            dueDate: defaultSchedule.nextDue || '',
            status: 'pending',
            equipmentType: equipment.type
          };
          
          setTasksState(prev => [initialTask, ...prev]);
        });
        
        setMaintenanceSchedules(defaultSchedules);
        
        setMachineState(prev => {
          if (!prev) return undefined;
          
          const updatedMachine = {
            ...prev,
            maintenanceSchedules: defaultSchedules
          };
          
          updateMachineInStorage(updatedMachine);
          
          return updatedMachine;
        });
      }
      
      setMachineDocuments(machineState.documents || []);
      setMachineOils(machineState.oils || []);
    }
  }, [machineState?.id, selectedEquipmentType]);
  
  const updateMachineInStorage = useCallback((updatedMachine: Machine) => {
    try {
      const { id, ...updates } = updatedMachine;
      updateMachine(id, updates);
    } catch (error) {
      console.error("Failed to update machine in storage:", error);
    }
  }, [updateMachine]);
  
  const handleServiceSubmit = (data: { equipmentType: string; description: string; issues?: string }) => {
    if (refuseUnsavedApiWrite()) return;
    const newServiceRecord: ServiceRecord = {
      id: `service-${Date.now()}`,
      date: new Date().toISOString(),
      performedBy: user?.name || 'Unknown user',
      equipmentType: data.equipmentType as any,
      description: data.description,
      issues: data.issues
    };
    
    setServiceHistoryState(prevRecords => [newServiceRecord, ...prevRecords]);
    
    setMachineState(prevState => {
      if (!prevState) return undefined;
      
      const updatedMachine = {
        ...prevState,
        serviceHistory: [newServiceRecord, ...(prevState.serviceHistory || [])]
      };
      
      updateMachineInStorage(updatedMachine);
      
      return updatedMachine;
    });
    
    toast({
      title: "Service registreret",
      description: `Service på ${data.equipmentType === 'crane' ? 'kran' : data.equipmentType === 'winch' ? 'spil' : 'lastbil'} er registreret.`,
    });
  };
  
  const handleLubricationSubmit = (data: { 
    equipmentType: EquipmentType; 
    notes: string;
    date: string;
    performedBy: string;
  }) => {
    if (refuseUnsavedApiWrite()) return;
    const newLubricationRecord: LubricationRecord = {
      id: `lubrication-${Date.now()}`,
      date: data.date,
      performedBy: data.performedBy,
      equipmentType: data.equipmentType,
      notes: data.notes
    };
    
    setLubricationHistoryState(prevRecords => [newLubricationRecord, ...prevRecords]);
    
    setMachineState(prevState => {
      if (!prevState) return undefined;
      
      const updatedMachine = {
        ...prevState,
        lubricationHistory: [newLubricationRecord, ...(prevState.lubricationHistory || [])]
      };
      
      updateMachineInStorage(updatedMachine);
      
      return updatedMachine;
    });
    
    let equipmentText = "lastbil";
    if (data.equipmentType === 'crane') {
      equipmentText = 'kran';
    } else if (data.equipmentType === 'winch') {
      equipmentText = 'spil';
    } else if (data.equipmentType === 'hooklift') {
      equipmentText = 'kroghejs';
    }
    
    toast({
      title: "Smøring registreret",
      description: `Smøring af ${equipmentText} er registreret.`,
    });
    
    const relatedSchedule = maintenanceSchedules.find(
      schedule => schedule.equipmentType === data.equipmentType
    );
    
    if (relatedSchedule) {
      let nextDueDate = new Date();
      
      if (relatedSchedule.interval === 'biweekly') {
        nextDueDate = addDays(new Date(), 14);
      } else if (relatedSchedule.interval === 'weekly') {
        nextDueDate = addDays(new Date(), 7);
      } else if (relatedSchedule.interval === 'monthly') {
        nextDueDate = addDays(new Date(), 30);
      } else if (relatedSchedule.interval === 'quarterly') {
        nextDueDate = addDays(new Date(), 90);
      } else if (relatedSchedule.interval === 'yearly') {
        nextDueDate = addDays(new Date(), 365);
      } else if (relatedSchedule.interval === 'custom' && relatedSchedule.customInterval) {
        nextDueDate = addDays(new Date(), relatedSchedule.customInterval);
      }
      
      const updatedSchedule = {
        ...relatedSchedule,
        lastPerformed: new Date().toISOString(),
        nextDue: nextDueDate.toISOString()
      };
      
      setMaintenanceSchedules(prevSchedules => 
        prevSchedules.map(schedule => 
          schedule.id === relatedSchedule.id ? updatedSchedule : schedule
        )
      );
      
      setMachineState(prevState => {
        if (!prevState) return undefined;
        
        const updatedSchedules = prevState.maintenanceSchedules 
          ? prevState.maintenanceSchedules.map(schedule => 
              schedule.id === relatedSchedule.id ? updatedSchedule : schedule
            )
          : [updatedSchedule];
          
        return {
          ...prevState,
          maintenanceSchedules: updatedSchedules
        };
      });
      
      const newTask: Task = {
        id: `task-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
        title: data.equipmentType === 'crane' ? 'Udskudssmøring' : `Smøring af ${equipmentText}`,
        description: `Planlagt smøring af ${equipmentText}${data.equipmentType === 'crane' ? ' udskud' : ''}`,
        dueDate: nextDueDate.toISOString(),
        status: 'pending',
        equipmentType: data.equipmentType
      };
      
      setTasksState(prevTasks => [newTask, ...prevTasks]);
      
      setMachineState(prevState => {
        if (!prevState) return undefined;
        const updatedMachine: Machine = {
          ...prevState,
          tasks: [newTask, ...(prevState.tasks || [])]
        };
        
        updateMachineInStorage(updatedMachine);
        
        return updatedMachine;
      });
      
      toast({
        title: "Næste deadline oprettet",
        description: `Ny smøre-opgave er planlagt til ${format(nextDueDate, 'dd/MM/yyyy')}.`,
      });
    }
  };
  
  const handleTaskSubmit = async (task: Task) => {
    if (!machineState) return false;
    if (isApiConfigured()) {
      const saved = await addTask(machineState.id, task);
      if (!saved) return false;
      setTasksState(prevTasks => [saved, ...prevTasks.filter((row) => row.id !== saved.id)]);
      setMachineState(prevState => prevState ? { ...prevState, tasks: [saved, ...(prevState.tasks || []).filter((row) => row.id !== saved.id)] } : prevState);
    } else {
      setTasksState(prevTasks => [task, ...prevTasks]);
      setMachineState(prevState => {
        if (!prevState) return undefined;
        const updatedMachine = {
          ...prevState,
          tasks: [task, ...(prevState.tasks || [])]
        };
        updateMachineInStorage(updatedMachine);
        return updatedMachine;
      });
    }
    toast({
      title: "Opgave oprettet",
      description: `Ny opgave "${task.title}" er blevet oprettet.`,
    });
    return true;
  };
  
  const handleTaskComplete = async (taskId: string, completedBy: string) => {
    if (processingAction) return;
    if (isApiConfigured() && machineState) {
      const saved = await updateTask(machineState.id, taskId, { status: 'completed', assignedTo: completedBy });
      if (saved === false) return;
    }
    
    try {
      setProcessingAction(true);
      
      // First update the state
      setTasksState(prevTasks => prevTasks.map(task => 
        task.id === taskId 
          ? { ...task, status: 'completed' as const, assignedTo: completedBy } 
          : task
      ));
      
      // Then update the machine state and save to localStorage
      setMachineState(prevState => {
        if (!prevState) return undefined;
        
        const updatedMachine: Machine = {
          ...prevState,
          tasks: prevState.tasks 
            ? prevState.tasks.map(task => 
                task.id === taskId
                  ? { ...task, status: 'completed' as const, assignedTo: completedBy }
                  : task
              )
            : []
        };
        
        // Use setTimeout to prevent UI blocking
        setTimeout(() => {
          if (!isApiConfigured()) updateMachineInStorage(updatedMachine);
          setProcessingAction(false);
          
          toast({
            title: "Opgave fuldført",
            description: `Opgaven er blevet markeret som fuldført af ${completedBy}.`,
          });
        }, 0);
        
        return updatedMachine;
      });
    } catch (error) {
      console.error("Error completing task:", error);
      setProcessingAction(false);
      
      toast({
        variant: "destructive",
        title: "Fejl ved markering af opgave",
        description: "Der opstod en fejl. Prøv venligst igen.",
      });
    }
  };

  const handleTaskUpdate = async (updatedTask: Task) => {
    if (processingAction || !machineState) return false;
    
    try {
      setProcessingAction(true);
      
      const saved = await updateTask(machineState.id, updatedTask.id, updatedTask);
      if (saved === false) {
        setProcessingAction(false);
        return false;
      }
      
      // Update local state
      setTasksState(prevTasks => prevTasks.map(task => 
        task.id === updatedTask.id ? updatedTask : task
      ));
      
      setMachineState(prevState => {
        if (!prevState) return undefined;
        
        return {
          ...prevState,
          tasks: prevState.tasks 
            ? prevState.tasks.map(task => 
                task.id === updatedTask.id ? updatedTask : task
              )
            : []
        };
      });
      
      setProcessingAction(false);
      
      toast({
        title: "Opgave opdateret",
        description: "Opgavedetaljerne er blevet gemt.",
      });
      return true;
    } catch (error) {
      console.error("Error updating task:", error);
      setProcessingAction(false);
      
      toast({
        variant: "destructive",
        title: "Fejl ved opdatering af opgave",
        description: "Der opstod en fejl. Prøv venligst igen.",
      });
      return false;
    }
  };
  
  const handleDocumentAdd = (newDocument: Document) => {
    if (refuseUnsavedApiWrite()) return;
    setMachineDocuments(prevDocs => [newDocument, ...prevDocs]);
    
    setMachineState(prevState => {
      if (!prevState) return undefined;
      
      const updatedMachine = {
        ...prevState,
        documents: [newDocument, ...(prevState.documents || [])]
      };
      
      updateMachineInStorage(updatedMachine);
      
      return updatedMachine;
    });
    
    toast({
      title: "Dokument tilføjet",
      description: `"${newDocument.title}" er blevet tilføjet til maskinen.`,
    });
  };

  const handleDocumentsAdd = (newDocuments: Document[]) => {
    if (refuseUnsavedApiWrite()) return;
    if (newDocuments.length === 0) return;
    setMachineDocuments(prevDocs => [...newDocuments, ...prevDocs]);
    
    setMachineState(prevState => {
      if (!prevState) return undefined;
      
      const updatedMachine = {
        ...prevState,
        documents: [...newDocuments, ...(prevState.documents || [])]
      };
      
      updateMachineInStorage(updatedMachine);
      
      return updatedMachine;
    });
    
    toast({
      title: "Filer tilføjet",
      description: `${newDocuments.length} filer er blevet tilføjet til maskinen.`,
    });
  };
  
  const handleDocumentUpdate = (updatedDocument: Document) => {
    if (refuseUnsavedApiWrite()) return;
    setMachineDocuments(prevDocs => 
      prevDocs.map(doc => 
        doc.id === updatedDocument.id ? updatedDocument : doc
      )
    );
    
    setMachineState(prevState => {
      if (!prevState) return undefined;
      
      const updatedMachine = {
        ...prevState,
        documents: prevState.documents
          ? prevState.documents.map(doc => 
              doc.id === updatedDocument.id ? updatedDocument : doc
            )
          : []
      };
      
      updateMachineInStorage(updatedMachine);
      
      return updatedMachine;
    });
    
    toast({
      title: "Dokument opdateret",
      description: `Tilladelser for "${updatedDocument.title}" er blevet opdateret.`,
    });
  };
  
  const handleOilAdd = (oilData: OilType) => {
    if (refuseUnsavedApiWrite()) return;
    setMachineOils(prevOils => [oilData, ...prevOils]);
    
    setMachineState(prevState => {
      if (!prevState) return undefined;
      
      const updatedMachine = {
        ...prevState,
        oils: [oilData, ...(prevState.oils || [])]
      };
      
      updateMachineInStorage(updatedMachine);
      
      return updatedMachine;
    });
    
    toast({
      title: "Olie tilføjet",
      description: `"${oilData.name}" er blevet tilføjet til maskinen.`,
    });
  };
  
  const handleMachineEdit = () => {
    setShowEditDialog(true);
  };
  
  const handleMachineDelete = () => {
    setShowDeleteDialog(true);
  };
  
  const confirmDeleteMachine = () => {
    if (!machineState) return;
    
    deleteMachine(machineState.id);
    navigate('/dashboard');
    
    toast({
      title: "Maskine slettet",
      description: `${machineState.name} er blevet slettet.`,
    });
  };
  
  const handleSaveMachine = (updatedMachine: Machine) => {
    // Ensure images property exists
    if (!updatedMachine.images) {
      updatedMachine.images = [];
    }
    
    setMachineState(updatedMachine);
    updateMachineInStorage(updatedMachine);
    
    setShowEditDialog(false);
    toast({
      title: "Ændringer gemt",
      description: "Maskinen er blevet opdateret.",
    });
    
    if (updatedMachine.models3D && updatedMachine.models3D.length > 0) {
      console.log(`Saved machine with ${updatedMachine.models3D.length} 3D models:`, updatedMachine.models3D);
    }
  };

  const handleUpdateMachine = (updatedMachine: Machine) => {
    // Ensure images property exists
    if (!updatedMachine.images) {
      updatedMachine.images = [];
    }

    if (apiRecordsUnavailable && machineState) {
      const collectionChanged = (['serviceHistory', 'lubricationHistory', 'documents', 'oils', 'maintenanceSchedules'] as const)
        .some((key) => JSON.stringify(machineState[key] || []) !== JSON.stringify(updatedMachine[key] || []));
      const persistableChanged = persistableMachinePatch({
        name: updatedMachine.name !== machineState.name ? updatedMachine.name : undefined,
        model: updatedMachine.model !== machineState.model ? updatedMachine.model : undefined,
        brand: updatedMachine.brand !== machineState.brand ? updatedMachine.brand : undefined,
        serialNumber: updatedMachine.serialNumber !== machineState.serialNumber ? updatedMachine.serialNumber : undefined,
        status: updatedMachine.status !== machineState.status ? updatedMachine.status : undefined,
        description: updatedMachine.description !== machineState.description ? updatedMachine.description : undefined,
        location: JSON.stringify(updatedMachine.location || null) !== JSON.stringify(machineState.location || null) ? updatedMachine.location : undefined,
        coordinates: JSON.stringify(updatedMachine.coordinates || null) !== JSON.stringify(machineState.coordinates || null) ? updatedMachine.coordinates : undefined,
        year: updatedMachine.year !== machineState.year ? updatedMachine.year : undefined,
        equipment: JSON.stringify(updatedMachine.equipment || []) !== JSON.stringify(machineState.equipment || []) ? updatedMachine.equipment : undefined,
        images: JSON.stringify(updatedMachine.images || []) !== JSON.stringify(machineState.images || []) ? updatedMachine.images : undefined,
        models3D: JSON.stringify(updatedMachine.models3D || []) !== JSON.stringify(machineState.models3D || []) ? updatedMachine.models3D : undefined,
        editPermissions: JSON.stringify(updatedMachine.editPermissions || []) !== JSON.stringify(machineState.editPermissions || []) ? updatedMachine.editPermissions : undefined,
      });
      if (collectionChanged && !persistableChanged) {
        refuseUnsavedApiWrite();
        return;
      }
    }
    
    setMachineState(updatedMachine);
    updateMachineInStorage(updatedMachine);
  };

  const handleTimeEntryUpdate = (entry: TimeEntry) => {
    setTimeEntries(prev => prev.map(e => e.id === entry.id ? entry : e));
    

  };

  const handleTimeEntryDelete = (entryId: string) => {
    setTimeEntries(prev => prev.filter(e => e.id !== entryId));
  };


  if (loading) {
    return (
      <div className="min-h-screen flex flex-col bg-background">
        <div className="flex-1 flex items-center justify-center">
          <div className="animate-pulse text-lg text-muted-foreground">Indlæser maskine...</div>
        </div>
      </div>
    );
  }

  if (notFound || !machineState) {
    return <MachineNotFound />;
  }

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <MachineDetailHeader 
        machine={machineState} 
        onEdit={handleMachineEdit}
        onDelete={hasPermission('admin') ? handleMachineDelete : undefined}
        onView3D={() => setShow3DDialog(true)}
      />
      
      <main className="flex-1 page-container py-8 overflow-y-auto">
        {isMobile && machineState && (
          <MobileFriendlyViewer machine={machineState} />
        )}

        <MachineOverview 
          machine={machineState} 
          onUpdateMachine={handleUpdateMachine}
        />

        {apiRecordsUnavailable && user?.capabilities?.readTimeEntries && machineState && (
          <div className="mt-6">
            <MachineTimeEntryHistory
              machineId={machineState.id}
              readAllTimeEntries={Boolean(user.capabilities.readAllTimeEntries)}
              refreshKey={timeHistoryKey}
            />
          </div>
        )}
        
        {/* Check if TimeTracking should be shown */}
        {user && ['mechanic','technician','blacksmith','admin','leader','lagermand'].includes(user.role) ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6">
            <TimeTracking
              machineId={machineState?.id || ''}
              equipmentType={selectedEquipmentType as EquipmentType}
              onTimeEntryUpdate={handleTimeEntryUpdate}
              onTimeEntryDelete={handleTimeEntryDelete}
              onServerTimeChanged={() => setTimeHistoryKey((key) => key + 1)}
            />
            <MachineDetailTabs
              machine={machineState}
              selectedEquipmentType={selectedEquipmentType}
              setSelectedEquipmentType={setSelectedEquipmentType}
              serviceRecords={serviceHistoryState}
              lubricationRecords={lubricationHistoryState}
              tasks={tasksState}
              documents={machineDocuments}
              oils={machineOils}
              onLubricationSubmit={handleLubricationSubmit}
              onServiceSubmit={handleServiceSubmit}
              onTaskSubmit={handleTaskSubmit}
              onTaskComplete={handleTaskComplete}
              onTaskUpdate={handleTaskUpdate}
              onDocumentAdd={handleDocumentAdd}
              onDocumentsAdd={handleDocumentsAdd}
              onDocumentUpdate={handleDocumentUpdate}
              onOilAdd={handleOilAdd}
              writesDisabled={apiRecordsUnavailable}
              taskWritesDisabled={false}
            />
          </div>
        ) : (
          <div className="mt-6">
            <MachineDetailTabs
              machine={machineState}
              selectedEquipmentType={selectedEquipmentType}
              setSelectedEquipmentType={setSelectedEquipmentType}
              serviceRecords={serviceHistoryState}
              lubricationRecords={lubricationHistoryState}
              tasks={tasksState}
              documents={machineDocuments}
              oils={machineOils}
              onLubricationSubmit={handleLubricationSubmit}
              onServiceSubmit={handleServiceSubmit}
              onTaskSubmit={handleTaskSubmit}
              onTaskComplete={handleTaskComplete}
              onTaskUpdate={handleTaskUpdate}
              onDocumentAdd={handleDocumentAdd}
              onDocumentsAdd={handleDocumentsAdd}
              onDocumentUpdate={handleDocumentUpdate}
              onOilAdd={handleOilAdd}
              writesDisabled={apiRecordsUnavailable}
              taskWritesDisabled={false}
            />
          </div>
        )}
        
        {hasPermission('leader') && machineState && (
          <div className="mt-6">
            <MachineOffersCard machineId={machineState.id} />
          </div>
        )}
        <MachineInfoCards machine={machineState} />
        {isApiConfigured() && user?.capabilities?.managePublicQr && machineState && (
          <div className="mt-6 space-y-6">
            <QrCodeManagerCard machine={machineState} />
            <PublicProfileEditor machineId={machineState.id} />
          </div>
        )}
      </main>
      
      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent className="max-w-3xl h-[90vh] flex flex-col p-0">
          <DialogHeader className="px-6 py-4 border-b">
            <DialogTitle>Rediger maskine</DialogTitle>
            <DialogDescription>
              Foretag ændringer til maskinens informationer.
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto">
            <MachineEditForm
              machine={machineState}
              onSave={handleSaveMachine}
              onCancel={() => setShowEditDialog(false)}
            />
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Er du sikker på at du vil slette denne maskine?</AlertDialogTitle>
            <AlertDialogDescription>
              Denne handling kan ikke fortrydes. Maskinen vil blive slettet permanent fra systemet.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuller</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDeleteMachine} className="bg-destructive text-destructive-foreground">
              Slet
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      
      {machineState && (
        <Machine3DViewer
          machine={machineState}
          isOpen={show3DDialog}
          onClose={() => setShow3DDialog(false)}
        />
      )}
    </div>
  );
};

export default MachineDetail;
