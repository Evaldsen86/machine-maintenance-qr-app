import { FormEvent, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { useMachines } from '@/hooks/useMachines';
import { isApiConfigured } from '@/lib/apiClient';
import {
  CustomerRecord,
  ProjectRecord,
  WorkOrderRecord,
  attachTaskToWorkOrder,
  completeWorkOrder,
  deleteCustomer,
  listCustomers,
  listProjects,
  listWorkOrders,
  saveCustomer,
  saveProject,
  saveWorkOrder,
} from '@/lib/workshopStore';

const CustomersWorkOrders = () => {
  const { user, hasPermission } = useAuth();
  const { machines, addTask } = useMachines();
  const canManage = hasPermission('leader') || Boolean(user?.capabilities?.manageCustomers);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [workOrders, setWorkOrders] = useState<WorkOrderRecord[]>([]);
  const [customerForm, setCustomerForm] = useState({ name: '', email: '', phone: '', city: '', registrationNo: '' });
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null);
  const [projectForm, setProjectForm] = useState({ name: '', customerId: '', number: '' });
  const [workOrderForm, setWorkOrderForm] = useState({
    title: '',
    number: '',
    customerId: '',
    machineId: '',
    billingMode: 'time_and_material' as WorkOrderRecord['billingMode'],
  });
  const [taskForm, setTaskForm] = useState({ workOrderId: '', title: '', machineId: '' });

  const load = async () => {
    try {
      const [nextCustomers, nextProjects, nextWorkOrders] = await Promise.all([
        listCustomers(),
        listProjects(),
        listWorkOrders(),
      ]);
      setCustomers(nextCustomers);
      setProjects(nextProjects);
      setWorkOrders(nextWorkOrders);
    } catch {
      toast({ variant: 'destructive', title: 'Kunder og arbejdsordrer kunne ikke hentes' });
    }
  };

  useEffect(() => {
    load().catch(() => undefined);
  }, []);

  const saveCustomerForm = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManage) {
      toast({ variant: 'destructive', title: 'Ændringen blev ikke gemt' });
      return;
    }
    try {
      await saveCustomer(customerForm, editingCustomerId || undefined);
      setCustomerForm({ name: '', email: '', phone: '', city: '', registrationNo: '' });
      setEditingCustomerId(null);
      await load();
      toast({ title: editingCustomerId ? 'Kunde opdateret' : 'Kunde oprettet' });
    } catch {
      toast({ variant: 'destructive', title: 'Kunden blev ikke gemt' });
    }
  };

  const saveProjectForm = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManage) {
      toast({ variant: 'destructive', title: 'Ændringen blev ikke gemt' });
      return;
    }
    try {
      await saveProject({
        name: projectForm.name,
        customerId: projectForm.customerId,
        number: projectForm.number || undefined,
        managerUserId: user?.id,
      });
      setProjectForm({ name: '', customerId: '', number: '' });
      await load();
      toast({ title: 'Projekt oprettet' });
    } catch {
      toast({ variant: 'destructive', title: 'Projektet blev ikke gemt' });
    }
  };

  const saveWorkOrderForm = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManage) {
      toast({ variant: 'destructive', title: 'Ændringen blev ikke gemt' });
      return;
    }
    try {
      await saveWorkOrder({
        title: workOrderForm.title,
        number: workOrderForm.number || undefined,
        customerId: workOrderForm.customerId || undefined,
        machineId: workOrderForm.machineId || undefined,
        billingMode: workOrderForm.billingMode,
        responsibleUserId: user?.id,
      });
      setWorkOrderForm({ title: '', number: '', customerId: '', machineId: '', billingMode: 'time_and_material' });
      await load();
      toast({ title: 'Arbejdsordre oprettet' });
    } catch {
      toast({ variant: 'destructive', title: 'Arbejdsordren blev ikke gemt' });
    }
  };

  const attachTask = async (event: FormEvent) => {
    event.preventDefault();
    const workOrder = workOrders.find((row) => row.id === taskForm.workOrderId);
    const machineId = taskForm.machineId || workOrder?.machineId || machines[0]?.id;
    if (!workOrder || !machineId || !taskForm.title.trim()) {
      toast({ variant: 'destructive', title: 'Opgaven blev ikke gemt', description: 'Vælg arbejdsordre, maskine og titel.' });
      return;
    }
    const created = await addTask(machineId, {
      id: `task-${Date.now()}`,
      title: taskForm.title.trim(),
      description: `Opgave på ${workOrder.number}`,
      dueDate: new Date(Date.now() + 7 * 86400000).toISOString(),
      status: 'pending',
      equipmentType: 'truck',
      customerId: workOrder.customerId || undefined,
      customerName: workOrder.customerName || undefined,
      workOrderId: isApiConfigured() ? workOrder.id : undefined,
    });
    if (!created) {
      toast({ variant: 'destructive', title: 'Opgaven blev ikke gemt' });
      return;
    }
    try {
      if (!isApiConfigured()) await attachTaskToWorkOrder(workOrder.id, created.id, created.title);
      else if (!created.workOrderId) await attachTaskToWorkOrder(workOrder.id, created.id);
      setTaskForm({ workOrderId: '', title: '', machineId: '' });
      await load();
      toast({ title: 'Opgave tilknyttet arbejdsordren' });
    } catch {
      toast({ variant: 'destructive', title: 'Opgaven blev ikke gemt' });
    }
  };

  return (
    <div className="page-container py-8 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Kunder og arbejdsordrer</h1>
        <p className="text-muted-foreground">Opret kunder, projekter og arbejdsordrer med nummer.</p>
      </div>

      <Card>
        <CardHeader><CardTitle>Kunder</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {canManage && (
            <form onSubmit={saveCustomerForm} className="grid gap-3 md:grid-cols-2">
              <div><Label htmlFor="customer-name">Navn</Label><Input id="customer-name" value={customerForm.name} onChange={(e) => setCustomerForm({ ...customerForm, name: e.target.value })} required /></div>
              <div><Label htmlFor="customer-email">Email</Label><Input id="customer-email" value={customerForm.email} onChange={(e) => setCustomerForm({ ...customerForm, email: e.target.value })} /></div>
              <div><Label htmlFor="customer-phone">Telefon</Label><Input id="customer-phone" value={customerForm.phone} onChange={(e) => setCustomerForm({ ...customerForm, phone: e.target.value })} /></div>
              <div><Label htmlFor="customer-city">By</Label><Input id="customer-city" value={customerForm.city} onChange={(e) => setCustomerForm({ ...customerForm, city: e.target.value })} /></div>
              <div><Label htmlFor="customer-cvr">CVR</Label><Input id="customer-cvr" value={customerForm.registrationNo} onChange={(e) => setCustomerForm({ ...customerForm, registrationNo: e.target.value })} /></div>
              <div className="flex items-end gap-2">
                <Button type="submit">{editingCustomerId ? 'Gem kunde' : 'Opret kunde'}</Button>
                {editingCustomerId && <Button type="button" variant="outline" onClick={() => { setEditingCustomerId(null); setCustomerForm({ name: '', email: '', phone: '', city: '', registrationNo: '' }); }}>Annuller</Button>}
              </div>
            </form>
          )}
          <div className="space-y-2">
            {customers.map((customer) => (
              <div key={customer.id} className="flex flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="font-medium break-words">{customer.name}</div>
                  <div className="text-sm text-muted-foreground break-words">{customer.city || customer.email || 'Ingen adresse'}</div>
                </div>
                {canManage && (
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => {
                      setEditingCustomerId(customer.id);
                      setCustomerForm({
                        name: customer.name,
                        email: customer.email || '',
                        phone: customer.phone || '',
                        city: customer.city || '',
                        registrationNo: customer.registrationNo || '',
                      });
                    }}>Rediger</Button>
                    <Button type="button" variant="destructive" size="sm" onClick={async () => {
                      try {
                        await deleteCustomer(customer.id);
                        await load();
                        toast({ title: 'Kunde slettet' });
                      } catch {
                        toast({ variant: 'destructive', title: 'Kunden blev ikke slettet' });
                      }
                    }}>Slet</Button>
                  </div>
                )}
              </div>
            ))}
            {customers.length === 0 && <p className="text-sm text-muted-foreground">Ingen kunder endnu.</p>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Projekter</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {canManage && (
            <form onSubmit={saveProjectForm} className="grid gap-3 md:grid-cols-3">
              <div><Label htmlFor="project-name">Navn</Label><Input id="project-name" value={projectForm.name} onChange={(e) => setProjectForm({ ...projectForm, name: e.target.value })} required /></div>
              <div>
                <Label>Kunde</Label>
                <Select value={projectForm.customerId} onValueChange={(value) => setProjectForm({ ...projectForm, customerId: value })}>
                  <SelectTrigger><SelectValue placeholder="Vælg kunde" /></SelectTrigger>
                  <SelectContent>{customers.map((customer) => <SelectItem key={customer.id} value={customer.id}>{customer.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label htmlFor="project-number">Nummer</Label><Input id="project-number" value={projectForm.number} onChange={(e) => setProjectForm({ ...projectForm, number: e.target.value })} placeholder="Tildeles automatisk" /></div>
              <Button type="submit">Opret projekt</Button>
            </form>
          )}
          {projects.map((project) => (
            <div key={project.id} className="rounded-md border p-3">
              <div className="font-medium">{project.number} · {project.name}</div>
              <div className="text-sm text-muted-foreground">{project.customerName || customers.find((row) => row.id === project.customerId)?.name}</div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Arbejdsordrer</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {canManage && (
            <form onSubmit={saveWorkOrderForm} className="grid gap-3 md:grid-cols-2">
              <div><Label htmlFor="wo-title">Titel</Label><Input id="wo-title" value={workOrderForm.title} onChange={(e) => setWorkOrderForm({ ...workOrderForm, title: e.target.value })} required /></div>
              <div><Label htmlFor="wo-number">Nummer</Label><Input id="wo-number" value={workOrderForm.number} onChange={(e) => setWorkOrderForm({ ...workOrderForm, number: e.target.value })} placeholder="F.eks. WO-1001" /></div>
              <div>
                <Label>Kunde</Label>
                <Select value={workOrderForm.customerId} onValueChange={(value) => setWorkOrderForm({ ...workOrderForm, customerId: value })}>
                  <SelectTrigger><SelectValue placeholder="Vælg kunde" /></SelectTrigger>
                  <SelectContent>{customers.map((customer) => <SelectItem key={customer.id} value={customer.id}>{customer.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label>Maskine</Label>
                <Select value={workOrderForm.machineId} onValueChange={(value) => setWorkOrderForm({ ...workOrderForm, machineId: value })}>
                  <SelectTrigger><SelectValue placeholder="Vælg maskine" /></SelectTrigger>
                  <SelectContent>{machines.map((machine) => <SelectItem key={machine.id} value={machine.id}>{machine.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label>Fakturering</Label>
                <Select value={workOrderForm.billingMode} onValueChange={(value) => setWorkOrderForm({ ...workOrderForm, billingMode: value as WorkOrderRecord['billingMode'] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="time_and_material">Tid og materialer</SelectItem>
                    <SelectItem value="fixed_price">Fast pris</SelectItem>
                    <SelectItem value="non_billable">Ikke fakturerbar</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-end"><Button type="submit">Opret arbejdsordre</Button></div>
            </form>
          )}
          {workOrders.map((order) => (
            <div key={order.id} className="rounded-md border p-3 space-y-2">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="font-medium break-words">{order.number} · {order.title}</div>
                  <div className="text-sm text-muted-foreground break-words">
                    {order.customerName || customers.find((row) => row.id === order.customerId)?.name || 'Ingen kunde'} · {order.billingMode} · {order.status}
                    {order.completedAt ? ` · fuldført ${new Date(order.completedAt).toLocaleString('da-DK')}` : ''}
                  </div>
                </div>
                {canManage && order.status !== 'completed' && (
                  <Button type="button" size="sm" variant="outline" onClick={async () => {
                    try {
                      await completeWorkOrder(order.id);
                      await load();
                      toast({ title: 'Arbejdsordre fuldført' });
                    } catch {
                      toast({ variant: 'destructive', title: 'Ændringen blev ikke gemt' });
                    }
                  }}>Fuldfør</Button>
                )}
              </div>
              {(order.tasks || []).map((task) => <div key={task.id} className="text-sm">Opgave: {task.title}</div>)}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Tilknyt opgave</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={attachTask} className="grid gap-3 md:grid-cols-3">
            <div>
              <Label>Arbejdsordre</Label>
              <Select
                value={taskForm.workOrderId}
                onValueChange={(value) => {
                  const order = workOrders.find((row) => row.id === value);
                  setTaskForm({
                    ...taskForm,
                    workOrderId: value,
                    machineId: order?.machineId || taskForm.machineId,
                  });
                }}
              >
                <SelectTrigger><SelectValue placeholder="Vælg arbejdsordre" /></SelectTrigger>
                <SelectContent>{workOrders.map((order) => <SelectItem key={order.id} value={order.id}>{order.number}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Maskine</Label>
              <Select value={taskForm.machineId} onValueChange={(value) => setTaskForm({ ...taskForm, machineId: value })}>
                <SelectTrigger><SelectValue placeholder="Vælg maskine" /></SelectTrigger>
                <SelectContent>{machines.map((machine) => <SelectItem key={machine.id} value={machine.id}>{machine.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label htmlFor="task-title">Opgavetitel</Label><Input id="task-title" value={taskForm.title} onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} required /></div>
            <Button type="submit">Tilknyt opgave</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
};

export default CustomersWorkOrders;
