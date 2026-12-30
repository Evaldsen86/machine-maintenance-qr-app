import { Equipment, EquipmentType, Machine, MachineStatus, Model3D, UserRole } from '@/types';
import { ApiTask, mapApiTask } from '@/lib/mapApiTask';

export interface ApiEquipment {
  id: string;
  type: string;
  brand?: string | null;
  model: string;
  serialNumber?: string | null;
  year?: string | null;
  nextServiceDate?: string | null;
  lastServiceDate?: string | null;
  specifications?: Record<string, string> | null;
  images?: string[] | null;
  models3D?: Model3D[] | null;
  manuals?: string[] | null;
}

export interface ApiMachine {
  id: string;
  name: string;
  model: string;
  brand?: string | null;
  serialNumber: string;
  status: string;
  description?: string | null;
  locationName?: string | null;
  locationAddress?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  year?: string | null;
  images?: string[] | null;
  models3D?: Model3D[] | null;
  editPermissions?: UserRole[];
  createdAt?: string;
  equipment?: ApiEquipment[];
  tasks?: ApiTask[];
  qrCode?: string | null;
  publicUrl?: string | null;
  metadata?: Record<string, unknown> | null;
}

const EQUIPMENT_TYPES: EquipmentType[] = ['truck', 'crane', 'winch', 'hooklift'];
const STATUSES: MachineStatus[] = ['active', 'inactive', 'maintenance', 'repair'];

const asEquipmentType = (value: string): EquipmentType =>
  EQUIPMENT_TYPES.includes(value as EquipmentType) ? (value as EquipmentType) : 'truck';

const asStatus = (value: string): MachineStatus =>
  STATUSES.includes(value as MachineStatus) ? (value as MachineStatus) : value === 'retired' ? 'inactive' : 'active';

const asSpecs = (value: Record<string, string> | null | undefined): Record<string, string> => {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, String(v)]));
};

export const mapApiEquipment = (row: ApiEquipment): Equipment => ({
  id: row.id,
  type: asEquipmentType(row.type),
  brand: row.brand || undefined,
  model: row.model,
  serialNumber: row.serialNumber || undefined,
  year: row.year || undefined,
  nextServiceDate: row.nextServiceDate || undefined,
  lastServiceDate: row.lastServiceDate || undefined,
  specifications: asSpecs(row.specifications || undefined),
  images: Array.isArray(row.images) ? row.images : [],
  models3D: Array.isArray(row.models3D) ? row.models3D : [],
  manuals: Array.isArray(row.manuals) ? row.manuals : [],
});

export const mapApiMachine = (row: ApiMachine): Machine => {
  const lat = row.latitude == null ? undefined : Number(row.latitude);
  const lng = row.longitude == null ? undefined : Number(row.longitude);
  const location = row.locationName
    ? {
        name: row.locationName,
        address: row.locationAddress || undefined,
        lat: Number.isFinite(lat) ? lat : undefined,
        lon: Number.isFinite(lng) ? lng : undefined,
      }
    : undefined;
  return {
    id: row.id,
    name: row.name,
    model: row.model,
    brand: row.brand || undefined,
    serialNumber: row.serialNumber,
    status: asStatus(row.status),
    description: row.description || undefined,
    location,
    coordinates: Number.isFinite(lat) && Number.isFinite(lng) ? { lat: lat as number, lng: lng as number } : undefined,
    year: row.year || undefined,
    equipment: (row.equipment || []).map(mapApiEquipment),
    images: Array.isArray(row.images) ? row.images : [],
    models3D: Array.isArray(row.models3D) ? row.models3D : [],
    qrCode: row.publicUrl || row.qrCode || undefined,
    editPermissions: row.editPermissions,
    createdAt: row.createdAt,
    serviceHistory: [],
    lubricationHistory: [],
    tasks: (row.tasks || []).map(mapApiTask),
    documents: [],
    oils: [],
    maintenanceSchedules: [],
  };
};

const locationName = (machine: Partial<Machine>): string | undefined => {
  if (!machine.location) return undefined;
  return typeof machine.location === 'string' ? machine.location : machine.location.name;
};

const locationAddress = (machine: Partial<Machine>): string | undefined => {
  if (!machine.location || typeof machine.location === 'string') return undefined;
  return machine.location.address;
};

export const toApiMachineBody = (machine: Partial<Machine>) => {
  const body: Record<string, unknown> = {};
  if (machine.name !== undefined) body.name = machine.name;
  if (machine.model !== undefined) body.model = machine.model;
  if (machine.brand) body.brand = machine.brand;
  if (machine.serialNumber) body.serialNumber = machine.serialNumber;
  if (machine.status !== undefined) body.status = machine.status;
  if (machine.description !== undefined) body.description = machine.description;
  const name = locationName(machine);
  if (name) body.locationName = name;
  const address = locationAddress(machine);
  if (address) body.locationAddress = address;
  if (machine.coordinates?.lat !== undefined) body.latitude = machine.coordinates.lat;
  if (machine.coordinates?.lng !== undefined) body.longitude = machine.coordinates.lng;
  if (machine.year) body.year = machine.year;
  if (machine.equipment) {
    body.equipment = machine.equipment.map((item) => ({
      id: item.id,
      type: item.type,
      brand: item.brand,
      model: item.model,
      serialNumber: item.serialNumber,
      year: item.year,
      nextServiceDate: item.nextServiceDate,
      lastServiceDate: item.lastServiceDate,
      specifications: item.specifications || {},
      images: item.images || [],
      models3D: item.models3D || [],
      manuals: item.manuals || [],
    }));
  }
  const metadata: Record<string, unknown> = {};
  if (machine.images) metadata.images = machine.images;
  if (machine.models3D) metadata.models3D = machine.models3D;
  if (machine.editPermissions) metadata.editPermissions = machine.editPermissions;
  if (Object.keys(metadata).length) body.metadata = metadata;
  return body;
};

export const persistableMachinePatch = (updates: Partial<Machine>) => {
  const keys: (keyof Machine)[] = [
    'name', 'model', 'brand', 'serialNumber', 'status', 'description', 'location',
    'coordinates', 'year', 'equipment', 'images', 'models3D', 'editPermissions',
  ];
  return keys.some((key) => updates[key] !== undefined);
};
