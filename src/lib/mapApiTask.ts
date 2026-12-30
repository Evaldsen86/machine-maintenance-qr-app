import { EquipmentType, Task, TaskPriority, TaskStatus } from '@/types';

export interface ApiTask {
  id: string;
  machineId: string;
  workOrderId?: string | null;
  workOrderNumber?: string | null;
  title: string;
  description?: string | null;
  status: string;
  priority?: string | null;
  dueDate?: string | null;
  createdAt?: string;
  estimatedHours?: number | null;
  assignedTo?: string;
  assignedToIds?: string[];
  equipmentType?: string;
  customerId?: string;
  customerName?: string;
  hourlyRate?: number;
  offerId?: string;
  approvedBy?: string;
  approvedAt?: string;
  invoiceId?: string;
  completedAt?: string | null;
}

const STATUSES: TaskStatus[] = [
  'awaiting-parts',
  'ready-for-repair',
  'pending',
  'in-progress',
  'completed',
  'canceled',
  'approved',
  'invoiced',
];
const PRIORITIES: TaskPriority[] = ['low', 'medium', 'high', 'critical'];
const EQUIPMENT: EquipmentType[] = ['truck', 'crane', 'winch', 'hooklift'];

export const mapApiTask = (row: ApiTask): Task => ({
  id: row.id,
  title: row.title,
  description: row.description || '',
  dueDate: row.dueDate || row.createdAt || new Date().toISOString(),
  createdAt: row.createdAt,
  status: STATUSES.includes(row.status as TaskStatus) ? (row.status as TaskStatus) : 'pending',
  priority: PRIORITIES.includes(row.priority as TaskPriority) ? (row.priority as TaskPriority) : 'medium',
  assignedTo: row.assignedTo,
  assignedToIds: row.assignedToIds,
  equipmentType: EQUIPMENT.includes(row.equipmentType as EquipmentType) ? (row.equipmentType as EquipmentType) : 'truck',
  estimatedHours: row.estimatedHours == null ? undefined : Number(row.estimatedHours),
  customerId: row.customerId,
  customerName: row.customerName,
  hourlyRate: row.hourlyRate,
  offerId: row.offerId,
  approvedBy: row.approvedBy,
  approvedAt: row.approvedAt,
  invoiceId: row.invoiceId,
  workOrderId: row.workOrderId || undefined,
  workOrderNumber: row.workOrderNumber || undefined,
  completedAt: row.completedAt || undefined,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const toApiTaskBody = (task: Partial<Task>, machineId?: string) => {
  const body: Record<string, unknown> = {};
  if (machineId) body.machineId = machineId;
  if (task.title !== undefined) body.title = task.title;
  if (task.description !== undefined) body.description = task.description;
  if (task.status !== undefined) body.status = task.status;
  if (task.priority !== undefined) body.priority = task.priority;
  if (task.dueDate !== undefined) body.dueDate = task.dueDate;
  if (task.estimatedHours !== undefined) body.estimatedHours = task.estimatedHours;
  if (task.equipmentType !== undefined) body.equipmentType = task.equipmentType;
  if (task.customerName !== undefined) body.customerName = task.customerName;
  if (task.customerId && UUID.test(task.customerId)) body.customerId = task.customerId;
  else if (task.customerName !== undefined && task.customerId === undefined) body.customerId = null;
  if (task.hourlyRate !== undefined) body.hourlyRate = task.hourlyRate;
  if (task.assignedToIds !== undefined) body.assignedToIds = task.assignedToIds;
  if (task.assignedTo !== undefined) body.assignedTo = task.assignedTo;
  else if (Array.isArray(task.assignedToIds) && task.assignedToIds.length === 0) body.assignedTo = null;
  if (task.workOrderId && UUID.test(task.workOrderId)) body.workOrderId = task.workOrderId;
  if (task.offerId !== undefined) body.offerId = task.offerId;
  if (task.approvedBy !== undefined) body.approvedBy = task.approvedBy;
  if (task.approvedAt !== undefined) body.approvedAt = task.approvedAt;
  if (task.invoiceId && UUID.test(task.invoiceId)) body.invoiceId = task.invoiceId;
  return body;
};

export const isServerId = (id: string | undefined): id is string => Boolean(id && UUID.test(id));
