import { api } from '@/lib/publicQr';
import { isApiConfigured } from '@/lib/apiClient';

export interface CustomerRecord {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  registrationNo?: string | null;
  addressLine1?: string | null;
  city?: string | null;
  postalCode?: string | null;
  country?: string | null;
  status?: string;
}

export interface ProjectRecord {
  id: string;
  number: string;
  name: string;
  customerId: string;
  customerName?: string | null;
  managerUserId: string;
  managerName?: string | null;
  status: string;
  completedAt?: string | null;
}

export interface WorkOrderRecord {
  id: string;
  number: string;
  title: string;
  projectId?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  machineId?: string | null;
  responsibleUserId: string;
  responsibleName?: string | null;
  billingMode: 'time_and_material' | 'fixed_price' | 'non_billable';
  status: string;
  completedAt?: string | null;
  tasks?: Array<{ id: string; title: string }>;
}

const CUSTOMERS_KEY = 'dashboard_customers';
const PROJECTS_KEY = 'dashboard_projects';
const WORK_ORDERS_KEY = 'dashboard_work_orders';

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

const writeJson = (key: string, value: unknown) => {
  localStorage.setItem(key, JSON.stringify(value));
};

const nextLocalNumber = (prefix: string, existing: string[]) => {
  const nums = existing
    .map((value) => Number(String(value).replace(prefix, '')))
    .filter((value) => Number.isFinite(value));
  const next = (nums.length ? Math.max(...nums) : 0) + 1;
  return `${prefix}${String(next).padStart(4, '0')}`;
};

export const listCustomers = async (): Promise<CustomerRecord[]> => {
  if (isApiConfigured()) return api<CustomerRecord[]>('/customers');
  return readJson<CustomerRecord[]>(CUSTOMERS_KEY, []);
};

export const saveCustomer = async (input: Partial<CustomerRecord> & { name: string }, id?: string): Promise<CustomerRecord> => {
  if (isApiConfigured()) {
    return id ? api<CustomerRecord>(`/customers/${id}`, 'PATCH', input) : api<CustomerRecord>('/customers', 'POST', input);
  }
  const rows = readJson<CustomerRecord[]>(CUSTOMERS_KEY, []);
  if (id) {
    const next = rows.map((row) => (row.id === id ? { ...row, ...input } : row));
    writeJson(CUSTOMERS_KEY, next);
    return next.find((row) => row.id === id) as CustomerRecord;
  }
  const created = { ...input, id: `customer-${Date.now()}`, status: 'active' };
  writeJson(CUSTOMERS_KEY, [created, ...rows]);
  return created;
};

export const deleteCustomer = async (id: string) => {
  if (isApiConfigured()) {
    await api(`/customers/${id}`, 'DELETE');
    return;
  }
  writeJson(CUSTOMERS_KEY, readJson<CustomerRecord[]>(CUSTOMERS_KEY, []).filter((row) => row.id !== id));
};

export const listProjects = async (): Promise<ProjectRecord[]> => {
  if (isApiConfigured()) return api<ProjectRecord[]>('/projects');
  return readJson<ProjectRecord[]>(PROJECTS_KEY, []);
};

export const saveProject = async (input: { name: string; customerId: string; managerUserId?: string; number?: string }): Promise<ProjectRecord> => {
  if (isApiConfigured()) return api<ProjectRecord>('/projects', 'POST', input);
  const rows = readJson<ProjectRecord[]>(PROJECTS_KEY, []);
  const created: ProjectRecord = {
    id: `project-${Date.now()}`,
    number: input.number?.trim() || nextLocalNumber('P-', rows.map((row) => row.number)),
    name: input.name,
    customerId: input.customerId,
    managerUserId: input.managerUserId || 'local',
    status: 'open',
  };
  writeJson(PROJECTS_KEY, [created, ...rows]);
  return created;
};

export const listWorkOrders = async (): Promise<WorkOrderRecord[]> => {
  if (isApiConfigured()) return api<WorkOrderRecord[]>('/work-orders');
  return readJson<WorkOrderRecord[]>(WORK_ORDERS_KEY, []);
};

export const saveWorkOrder = async (input: {
  title: string;
  number?: string;
  customerId?: string;
  projectId?: string;
  machineId?: string;
  billingMode: WorkOrderRecord['billingMode'];
  responsibleUserId?: string;
}): Promise<WorkOrderRecord> => {
  if (isApiConfigured()) return api<WorkOrderRecord>('/work-orders', 'POST', input);
  if (input.billingMode !== 'non_billable' && !input.customerId) {
    throw new Error('A billable work order requires a customer');
  }
  const rows = readJson<WorkOrderRecord[]>(WORK_ORDERS_KEY, []);
  const number = input.number?.trim() || nextLocalNumber('WO-', rows.map((row) => row.number));
  if (rows.some((row) => row.number === number)) throw new Error('Work order number already exists');
  const created: WorkOrderRecord = {
    id: `work-order-${Date.now()}`,
    number,
    title: input.title,
    customerId: input.customerId || null,
    projectId: input.projectId || null,
    machineId: input.machineId || null,
    responsibleUserId: input.responsibleUserId || 'local',
    billingMode: input.billingMode,
    status: 'open',
    completedAt: null,
    tasks: [],
  };
  writeJson(WORK_ORDERS_KEY, [created, ...rows]);
  return created;
};

export const completeWorkOrder = async (id: string): Promise<WorkOrderRecord> => {
  if (isApiConfigured()) return api<WorkOrderRecord>(`/work-orders/${id}`, 'PATCH', { status: 'completed' });
  const rows = readJson<WorkOrderRecord[]>(WORK_ORDERS_KEY, []);
  const next = rows.map((row) => (row.id === id ? { ...row, status: 'completed', completedAt: new Date().toISOString() } : row));
  writeJson(WORK_ORDERS_KEY, next);
  return next.find((row) => row.id === id) as WorkOrderRecord;
};

export const attachTaskToWorkOrder = async (workOrderId: string, taskId: string, title?: string) => {
  if (isApiConfigured()) return api(`/work-orders/${workOrderId}/tasks`, 'POST', { taskId });
  const rows = readJson<WorkOrderRecord[]>(WORK_ORDERS_KEY, []);
  writeJson(
    WORK_ORDERS_KEY,
    rows.map((row) => (row.id === workOrderId ? { ...row, tasks: [...(row.tasks || []), { id: taskId, title: title || taskId }] } : row))
  );
};
