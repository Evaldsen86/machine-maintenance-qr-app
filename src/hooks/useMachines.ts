import { useState, useEffect, useCallback } from 'react';
import { Machine, Task } from '@/types';
import { mockMachines } from '@/data/mockData';
import { toast } from "@/components/ui/use-toast";
import { isApiConfigured } from '@/lib/apiClient';
import { api } from '@/lib/publicQr';
import { ApiMachine, mapApiMachine, persistableMachinePatch, toApiMachineBody } from '@/lib/mapApiMachine';
import { ApiTask, isServerId, mapApiTask, toApiTaskBody } from '@/lib/mapApiTask';
import { useAuth } from '@/hooks/useAuth';

const LOCAL_STORAGE_KEY = 'dashboard_machines';

const readLocalMachines = (): Machine[] => {
  try {
    const storedMachines = localStorage.getItem(LOCAL_STORAGE_KEY);
    return storedMachines ? JSON.parse(storedMachines) : mockMachines;
  } catch (error) {
    console.error("Error loading machines from localStorage:", error);
    return mockMachines;
  }
};

export const useMachines = () => {
  const apiMode = isApiConfigured();
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [machines, setMachines] = useState<Machine[]>(() => (apiMode ? [] : readLocalMachines()));
  const [ready, setReady] = useState(!apiMode);

  const saveMachines = useCallback((updatedMachines: Machine[]) => {
    if (apiMode) return;
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(updatedMachines));
      console.log("Saved machines to localStorage successfully");
    } catch (error) {
      console.error("Error saving machines to localStorage:", error);
      toast({
        variant: "destructive",
        title: "Fejl ved gemning",
        description: "Kunne ikke gemme data. Kontroller din browser's indstillinger for lokal lagring.",
      });
    }
  }, [apiMode]);

  const reloadFromApi = useCallback(async () => {
    const rows = await api<ApiMachine[]>('/machines');
    setMachines(rows.map(mapApiMachine));
    setReady(true);
  }, []);

  useEffect(() => {
    if (!apiMode) return;
    if (authLoading) return;
    if (!isAuthenticated) {
      setMachines([]);
      setReady(true);
      return;
    }
    let cancelled = false;
    setReady(false);
    api<ApiMachine[]>('/machines')
      .then((rows) => {
        if (!cancelled) setMachines(rows.map(mapApiMachine));
      })
      .catch(() => {
        if (!cancelled) {
          toast({
            variant: "destructive",
            title: "Maskinerne kunne ikke hentes",
            description: "Prøv igen om et øjeblik.",
          });
        }
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [apiMode, authLoading, isAuthenticated]);

  const updateMachine = useCallback((machineId: string, updates: Partial<Machine>) => {
    if (apiMode && !persistableMachinePatch(updates)) return;
    setMachines(prevMachines => {
      const updatedMachines = prevMachines.map(machine => 
        machine.id === machineId ? { ...machine, ...updates } : machine
      );
      saveMachines(updatedMachines);
      return updatedMachines;
    });
    if (apiMode && persistableMachinePatch(updates)) {
      const current = machines.find((machine) => machine.id === machineId);
      const body = toApiMachineBody({ ...current, ...updates, id: machineId });
      api<ApiMachine>(`/machines/${machineId}`, 'PATCH', body)
        .then((row) => {
          const mapped = mapApiMachine(row);
          setMachines((prev) => prev.map((machine) => (
            machine.id === machineId
              ? { ...machine, ...mapped, tasks: machine.tasks, serviceHistory: machine.serviceHistory, lubricationHistory: machine.lubricationHistory, documents: machine.documents, oils: machine.oils, maintenanceSchedules: machine.maintenanceSchedules }
              : machine
          )));
        })
        .catch(() => {
          toast({ variant: "destructive", title: "Kunne ikke gemme maskinen" });
          reloadFromApi().catch(() => undefined);
        });
    }
  }, [apiMode, machines, reloadFromApi, saveMachines]);

  const replaceTask = (machineId: string, task: Task) => {
    setMachines((prevMachines) => prevMachines.map((machine) => {
      if (machine.id !== machineId) return machine;
      const exists = (machine.tasks || []).some((row) => row.id === task.id);
      return {
        ...machine,
        tasks: exists
          ? (machine.tasks || []).map((row) => (row.id === task.id ? { ...row, ...task } : row))
          : [task, ...(machine.tasks || [])],
      };
    }));
  };

  const updateTask = useCallback(async (machineId: string, taskId: string, taskUpdates: any) => {
    if (!apiMode) {
      setMachines(prevMachines => {
        const updatedMachines = prevMachines.map(machine => {
          if (machine.id === machineId) {
            return {
              ...machine,
              tasks: machine.tasks?.map(task => 
                task.id === taskId ? { ...task, ...taskUpdates } : task
              ) || []
            };
          }
          return machine;
        });
        saveMachines(updatedMachines);
        return updatedMachines;
      });
      return true;
    }
    if (!isServerId(taskId)) {
      toast({ variant: "destructive", title: "Ændringen blev ikke gemt", description: "Opgaven findes ikke på serveren." });
      return false;
    }
    try {
      const saved = mapApiTask(await api<ApiTask>(`/tasks/${taskId}`, 'PATCH', toApiTaskBody(taskUpdates, machineId)));
      replaceTask(machineId, saved);
      return true;
    } catch {
      toast({ variant: "destructive", title: "Ændringen blev ikke gemt", description: "Opgaven blev ikke gemt på serveren." });
      return false;
    }
  }, [apiMode, saveMachines]);

  const addTask = useCallback(async (machineId: string, task: Task) => {
    if (!apiMode) {
      setMachines(prevMachines => {
        const updatedMachines = prevMachines.map(machine => {
          if (machine.id === machineId) {
            return {
              ...machine,
              tasks: [task, ...(machine.tasks || [])]
            };
          }
          return machine;
        });
        saveMachines(updatedMachines);
        return updatedMachines;
      });
      return task;
    }
    try {
      const saved = mapApiTask(await api<ApiTask>('/tasks', 'POST', toApiTaskBody(task, machineId)));
      replaceTask(machineId, saved);
      return saved;
    } catch {
      toast({ variant: "destructive", title: "Opgaven blev ikke gemt", description: "Opgaven blev ikke gemt på serveren." });
      return null;
    }
  }, [apiMode, saveMachines]);

  const addMachine = useCallback(async (newMachine: Machine) => {
    if (!apiMode) {
      setMachines(prevMachines => {
        const updatedMachines = [newMachine, ...prevMachines];
        saveMachines(updatedMachines);
        return updatedMachines;
      });
      return newMachine;
    }
    const created = mapApiMachine(await api<ApiMachine>('/machines', 'POST', toApiMachineBody(newMachine)));
    setMachines((prev) => [created, ...prev.filter((machine) => machine.id !== created.id)]);
    return created;
  }, [apiMode, saveMachines]);

  const deleteMachine = useCallback((machineId: string) => {
    setMachines(prevMachines => {
      const updatedMachines = prevMachines.filter(machine => machine.id !== machineId);
      saveMachines(updatedMachines);
      return updatedMachines;
    });
    if (apiMode) {
      api(`/machines/${machineId}`, 'DELETE').catch(() => {
        toast({ variant: "destructive", title: "Kunne ikke slette maskinen" });
        reloadFromApi().catch(() => undefined);
      });
    }
  }, [apiMode, reloadFromApi, saveMachines]);

  const getMachine = useCallback((machineId: string) => {
    if (!machineId) return undefined;
    // Try exact match first
    let found = machines.find(machine => machine.id === machineId);
    // If not found, try case-insensitive match
    if (!found) {
      const machineIdLower = machineId.toLowerCase();
      found = machines.find(machine => machine.id.toLowerCase() === machineIdLower);
    }
    return found;
  }, [machines]);

  return {
    machines,
    setMachines,
    updateMachine,
    updateTask,
    addTask,
    addMachine,
    deleteMachine,
    getMachine,
    saveMachines,
    ready,
  };
};
