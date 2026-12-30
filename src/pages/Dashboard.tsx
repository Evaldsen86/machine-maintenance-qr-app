import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { 
  Card, 
  CardContent,
  CardHeader, 
  CardTitle 
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Plus, QrCode, Search, Truck, MapPin, Trash, QrCodeIcon, Clock, CalendarDays, FileText, LayoutDashboard } from 'lucide-react';
import { Dialog, DialogContent } from "@/components/ui/dialog";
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
import MachineCard from '@/components/MachineCard';
import MachineMap from '@/components/MachineMap';
import MachineAddForm from '@/components/machine/MachineAddForm';
import { BatchQRGenerator } from '@/components/machine/BatchQRGenerator';
import TaskOverview from '@/components/dashboard/TaskOverview';
import TaskCalendar from '@/components/dashboard/TaskCalendar';
import TechnicianTaskList from '@/components/dashboard/TechnicianTaskList';
import ManagerOverview from '@/components/dashboard/ManagerOverview';
import TaskDialog from '@/components/dashboard/TaskDialog';
import OfferPanel from '@/components/dashboard/OfferPanel';
import UninvoicedWorkWidget from '@/components/dashboard/UninvoicedWorkWidget';
import { useAuth } from '@/hooks/useAuth';
import { useMachines } from '@/hooks/useMachines';
import QRScanner from '@/components/QRScanner';
import { Machine, Task, User } from '@/types';
import { mockUsers } from '@/data/mockData';
import { isApiConfigured } from '@/lib/apiClient';
import { useCompanyAssignees } from '@/hooks/useAssigneeName';
import { getTaskAssigneeIds } from '@/utils/taskAssignees';
import { toast } from "@/components/ui/use-toast";

const Dashboard = () => {
  const { user, hasPermission } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const tabFromUrl = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState(tabFromUrl || 'grid');
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'map'>('grid');
  const [selectedMachine, setSelectedMachine] = useState<Machine | null>(null);
  
  const { machines, updateTask, addTask, addMachine, deleteMachine, ready } = useMachines();
  
  const [showAddMachineDialog, setShowAddMachineDialog] = useState(false);
  const [machineToDelete, setMachineToDelete] = useState<Machine | null>(null);
  const [taskViewMode, setTaskViewMode] = useState<'machine' | 'technician'>('machine');
  const [selectedTechnicianId, setSelectedTechnicianId] = useState<string | null>(() => {
    const tech = searchParams.get('technician');
    return tech || null;
  });
  const [dashboardTask, setDashboardTask] = useState<Task | null>(null);
  const [dashboardMachine, setDashboardMachine] = useState<Machine | null>(null);
  const [showTaskDialog, setShowTaskDialog] = useState(false);

  const apiMode = isApiConfigured();
  const companyAssignees = useCompanyAssignees(apiMode);
  const technicians = React.useMemo(() => {
    const technicianRoles = ['technician', 'mechanic', 'blacksmith', 'admin'];
    if (apiMode) {
      const assignedIds = new Set(
        machines.flatMap((machine) => (machine.tasks || []).flatMap((task) => getTaskAssigneeIds(task)))
      );
      return companyAssignees
        .filter((u) => technicianRoles.includes(u.role) || assignedIds.has(u.id))
        .map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          role: (technicianRoles.includes(u.role) ? u.role : 'technician') as User['role'],
        }));
    }
    const stored = localStorage.getItem('users');
    try {
      const users = stored ? JSON.parse(stored) : mockUsers;
      return users.filter((u: { role: string }) => technicianRoles.includes(u.role));
    } catch {
      return mockUsers.filter(u => technicianRoles.includes(u.role));
    }
  }, [apiMode, companyAssignees, machines]);

  useEffect(() => {
    if (tabFromUrl && ['grid', 'map', 'tasks', 'calendar', 'offers', 'qr', 'leader'].includes(tabFromUrl)) {
      setActiveTab(tabFromUrl);
    }
  }, [tabFromUrl]);

  useEffect(() => {
    const tech = searchParams.get('technician');
    if (tech) setSelectedTechnicianId(tech);
  }, [searchParams]);

  const handleTaskClick = (task: Task, machine: Machine) => {
    setDashboardTask(task);
    setDashboardMachine(machine);
    setShowTaskDialog(true);
  };

  const handleTaskUpdateFromDialog = async (updatedTask: Task) => {
    if (!dashboardMachine) return false;
    const saved = await updateTask(dashboardMachine.id, updatedTask.id, updatedTask);
    if (saved === false) return false;
    setDashboardTask(updatedTask);
    return true;
  };
  
  const filteredMachines = machines.filter(machine => 
    machine.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    machine.model.toLowerCase().includes(searchQuery.toLowerCase()) ||
    machine.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
    (machine.qrCode && machine.qrCode.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  const handleSelectMachine = (machine: Machine) => {
    setSelectedMachine(machine);
    if (viewMode === 'map') {
      navigate(`/machine/${machine.id}`);
    }
  };

  const handleAddMachine = async (newMachine: Machine) => {
    try {
      const created = await addMachine(newMachine);
      setShowAddMachineDialog(false);
      navigate(`/machine/${created.id}`);
      toast({
        title: "Maskine tilføjet",
        description: `${created.name} er blevet tilføjet til systemet.`,
      });
    } catch {
      toast({
        variant: "destructive",
        title: "Kunne ikke oprette maskinen",
        description: "Maskinen blev ikke gemt. Prøv igen.",
      });
    }
  };

  const handleDeleteMachine = (machine: Machine) => {
    setMachineToDelete(machine);
  };

  const confirmDeleteMachine = () => {
    if (!machineToDelete) return;
    
    deleteMachine(machineToDelete.id);
    setMachineToDelete(null);
    
    toast({
      title: "Maskine slettet",
      description: `${machineToDelete.name} er blevet fjernet fra systemet.`,
    });
  };

  const renderMachineCard = (machine: Machine) => {
    return (
      <div key={machine.id} className="relative">
        <MachineCard 
          machine={machine} 
          onEdit={() => {
            navigate(`/machine/${machine.id}`);
          }}
        />
        {hasPermission('admin') && (
          <Button
            variant="destructive"
            size="sm"
            className="absolute top-2 right-2 h-8 w-8 p-0 z-20"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              handleDeleteMachine(machine);
            }}
          >
            <Trash className="h-4 w-4" />
          </Button>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <main className="flex-1">
        <div className="page-container">
          {!ready && <p className="text-muted-foreground mb-4">Henter maskiner…</p>}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
            <div>
              <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
              <p className="text-muted-foreground">
                Velkommen, {user?.name}! Her er en oversigt over dine maskiner.
              </p>
            </div>
            
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <Button 
                variant="outline" 
                onClick={() => setShowQrScanner(true)}
                className="flex items-center gap-2"
              >
                <QrCode className="h-4 w-4" />
                <span className="hidden sm:inline">Scan QR</span>
              </Button>
              
              {hasPermission('admin') && (
                <Button 
                  className="flex items-center gap-2"
                  onClick={() => setShowAddMachineDialog(true)}
                >
                  <Plus className="h-4 w-4" />
                  <span>Ny Maskine</span>
                </Button>
              )}
            </div>
          </div>
          
          <div className="grid grid-cols-1 gap-6">
            <Card className="overflow-hidden">
              <div className="md:hidden">
                <img 
                  src={machines[0]?.equipment[0]?.images?.[0] || '/placeholder.svg'} 
                  alt="Maskine banner" 
                  className="w-full h-24 object-cover"
                />
              </div>
              
              <CardContent className="p-6">
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                  <Card className="glass">
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">
                        Maskiner i alt
                      </CardTitle>
                      <Truck className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold">{machines.length}</div>
                      <p className="text-xs text-muted-foreground">
                        Lastbiler, kraner og spil
                      </p>
                    </CardContent>
                  </Card>
                  
                  <Card className="glass">
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">
                        Aktive Opgaver
                      </CardTitle>
                      <Truck className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold">{machines.reduce((sum, m) => sum + (m.tasks || []).filter(t => ['awaiting-parts', 'ready-for-repair', 'pending', 'in-progress'].includes(t.status)).length, 0)}</div>
                      <p className="text-xs text-muted-foreground">
                        Planlagte serviceopgaver
                      </p>
                    </CardContent>
                  </Card>
                  
                  <Card className="glass">
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">
                        Servicerede i år
                      </CardTitle>
                      <Truck className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold">{machines.filter(m => (m.serviceHistory || []).some(r => new Date(r.date).getFullYear() === new Date().getFullYear())).length}</div>
                      <p className="text-xs text-muted-foreground">
                        Maskiner med service i {new Date().getFullYear()}
                      </p>
                    </CardContent>
                  </Card>
                  
                  <UninvoicedWorkWidget canReadBilling={Boolean(user?.capabilities?.readInvoices)} />
                  <Card className="glass">
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">
                        Lokationer
                      </CardTitle>
                      <MapPin className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold">{[...new Set(machines.map(m => typeof m.location === 'string' ? m.location : m.location?.name).filter(Boolean))].length}</div>
                      <p className="text-xs text-muted-foreground">
                        Aktive placeringer
                      </p>
                    </CardContent>
                  </Card>
                </div>
              </CardContent>
            </Card>
            
            <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div className="w-full min-w-0">
                <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
                  <TabsTrigger value="grid" onClick={() => setViewMode('grid')}>
                    <Truck className="h-4 w-4 mr-2" />
                    Grid
                  </TabsTrigger>
                  <TabsTrigger value="map" onClick={() => setViewMode('map')}>
                    <MapPin className="h-4 w-4 mr-2" />
                    Kort
                  </TabsTrigger>
                  <TabsTrigger value="tasks">
                    <Clock className="h-4 w-4 mr-2" />
                    Opgaver
                  </TabsTrigger>
                  <TabsTrigger value="calendar">
                    <CalendarDays className="h-4 w-4 mr-2" />
                    Kalender
                  </TabsTrigger>
                  {(hasPermission('leader') || hasPermission('admin')) && (
                    <TabsTrigger value="leader">
                      <LayoutDashboard className="h-4 w-4 mr-2" />
                      Leder
                    </TabsTrigger>
                  )}
                  {hasPermission('leader') && (
                    <TabsTrigger value="offers">
                      <FileText className="h-4 w-4 mr-2" />
                      Tilbud
                    </TabsTrigger>
                  )}
                  {hasPermission('admin') && (
                    <TabsTrigger value="qr">
                      <QrCodeIcon className="h-4 w-4 mr-2" />
                      QR-koder
                    </TabsTrigger>
                  )}
                </TabsList>
                </div>

                <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto sm:min-w-[200px]">
                  <div className="relative w-full">
                    <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Søg maskiner..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="pl-8 w-full min-w-0"
                    />
                  </div>
                </div>
              </div>

              <TabsContent value="grid" className="space-y-4">
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                  {filteredMachines.map(renderMachineCard)}
                </div>
              </TabsContent>

              <TabsContent value="map" className="space-y-4">
                <MachineMap
                  machines={filteredMachines}
                  selectedMachine={selectedMachine}
                  onSelectMachine={handleSelectMachine}
                />
              </TabsContent>

              <TabsContent value="tasks" className="space-y-4">
                <div className="flex gap-2 mb-4">
                  <Button
                    variant={taskViewMode === 'machine' ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => setTaskViewMode('machine')}
                  >
                    Efter maskine
                  </Button>
                  <Button
                    variant={taskViewMode === 'technician' ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => setTaskViewMode('technician')}
                  >
                    Efter tekniker
                  </Button>
                </div>
                {taskViewMode === 'machine' ? (
                  <TaskOverview 
                    machines={machines} 
                    onTaskUpdate={async (updatedTask, machineId) => {
                      const saved = await updateTask(machineId, updatedTask.id, updatedTask);
                      return saved !== false;
                    }}
                  />
                ) : (
                  <TechnicianTaskList
                    machines={machines}
                    technicians={technicians}
                    selectedTechnicianId={selectedTechnicianId}
                    onTechnicianSelect={setSelectedTechnicianId}
                    onTaskClick={handleTaskClick}
                  />
                )}
              </TabsContent>

              <TabsContent value="calendar" className="space-y-4">
                <TaskCalendar machines={machines} onTaskClick={handleTaskClick} />
              </TabsContent>

              {(hasPermission('leader') || hasPermission('admin')) && (
                <TabsContent value="leader" className="space-y-4">
                  <ManagerOverview
                    machines={machines}
                    technicians={technicians}
                    onTaskClick={handleTaskClick}
                  />
                </TabsContent>
              )}

              {hasPermission('leader') && (
                <TabsContent value="offers" className="space-y-4">
                  <OfferPanel addTask={addTask} />
                </TabsContent>
              )}

              {hasPermission('admin') && (
                <TabsContent value="qr" className="space-y-4">
                  <BatchQRGenerator machines={machines} />
                </TabsContent>
              )}
            </Tabs>
          </div>
        </div>
      </main>
      
      {showQrScanner && (
        <QRScanner onClose={() => setShowQrScanner(false)} />
      )}

      <Dialog open={showAddMachineDialog} onOpenChange={setShowAddMachineDialog}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto [&>div]:min-h-0">
          <MachineAddForm
            onSave={handleAddMachine}
            onCancel={() => setShowAddMachineDialog(false)}
          />
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!machineToDelete} onOpenChange={(open) => !open && setMachineToDelete(null)}>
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

      {dashboardTask && dashboardMachine && (
        <TaskDialog
          task={dashboardTask}
          machine={dashboardMachine}
          isOpen={showTaskDialog}
          onClose={() => {
            setShowTaskDialog(false);
            setDashboardTask(null);
            setDashboardMachine(null);
          }}
          onTaskUpdate={(updatedTask) => handleTaskUpdateFromDialog(updatedTask)}
        />
      )}
    </div>
  );
};

export default Dashboard;
