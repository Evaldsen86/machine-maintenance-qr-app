export type UserRole = 'admin' | 'leader' | 'finance' | 'lagermand' | 'mechanic' | 'technician' | 'driver' | 'blacksmith' | 'guest' | 'viewer' | 'customer';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt?: string;
  profileImage?: string | null;
  phone?: string;
  certificates?: string[];
  skills?: string[];
  notes?: string;
  passcode?: string;
  canRegisterService?: boolean;
  canRegisterLubrication?: boolean;
  /** Granted by the backend; absent for demo users. */
  capabilities?: Capabilities;
  mustChangePassword?: boolean;
}

export interface Capabilities {
  readMachines: boolean;
  manageMachines: boolean;
  managePublicQr: boolean;
  readTimeEntries: boolean;
  readAllTimeEntries: boolean;
  readAutomation?: boolean;
  manageAutomation?: boolean;
  manageUsers?: boolean;
  readCustomers?: boolean;
  manageCustomers?: boolean;
  readWorkOrders?: boolean;
  manageWorkOrders?: boolean;
  writeTasks?: boolean;
  manageRates?: boolean;
  readCostRates?: boolean;
  readSalesRates?: boolean;
  exportPayroll?: boolean;
  readInventory?: boolean;
  manageInventory?: boolean;
  consumeInventory?: boolean;
  readInventoryCost?: boolean;
  readInvoices?: boolean;
  manageInvoices?: boolean;
}

export interface Location {
  id?: string;
  name: string;
  address?: string;
  postalCode?: string;
  country?: string;
  lat?: number;
  lon?: number;
}

export interface Equipment {
  id: string;
  type: EquipmentType;
  brand?: string;
  model: string;
  serialNumber?: string;
  year?: string;
  nextServiceDate?: string;
  lastServiceDate?: string;
  images?: string[];
  models3D?: Model3D[];
  manuals?: string[];
  specifications?: Record<string, string>;
}

export interface Machine {
  /**
   * NOTE: id is a string in the frontend, but must be converted to a number
   * when calling backend or Supabase functions, as the database expects a number.
   */
  id: string;
  name: string;
  description?: string;
  status: MachineStatus;
  location?: string | Location;
  coordinates?: { lat: number; lng: number };
  serialNumber?: string;
  model: string;
  brand?: string;
  year?: string;
  equipment: Equipment[];
  serviceHistory?: ServiceRecord[];
  lubricationHistory?: LubricationRecord[];
  maintenanceSchedules?: MaintenanceSchedule[];
  tasks?: Task[];
  documents?: Document[];
  oils?: OilType[];
  images?: string[];
  models3D?: Model3D[];
  qrCode?: string;
  qr_data?: {
    width: number;
    margin: number;
    errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H';
    color: {
      dark: string;
      light: string;
    };
    format: 'png' | 'svg' | 'pdf';
    includeLogo: boolean;
    logoSize: number;
    logoUrl?: string;
  };
  editPermissions?: UserRole[];
  createdAt?: string;
}

export type MachineStatus = 'active' | 'inactive' | 'maintenance' | 'repair';

export type EquipmentType = 'truck' | 'crane' | 'winch' | 'hooklift';

export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';

export type TaskStatus = 
  | 'awaiting-parts'   // Afventer reservedele - skjult for teknikere indtil klar
  | 'ready-for-repair' // Klar til reparation - synlig og kan prioriteres
  | 'pending'          // Afventer/planlagt
  | 'in-progress'      // I gang
  | 'completed'        // Færdig
  | 'canceled'         // Annulleret
  | 'approved'         // Godkendt
  | 'invoiced';        // Faktureret

export interface Task {
  id: string;
  title: string;
  description: string;
  dueDate: string;
  createdAt?: string;
  status: TaskStatus;
  priority?: TaskPriority;
  /** Primær tildeling (bagudkompatibilitet ved én person; ellers som assignedToIds[0]) */
  assignedTo?: string;
  /** Alle tildelte teknikere (orden bevares). Ved flere personer inkl. primær. */
  assignedToIds?: string[];
  equipmentType: EquipmentType;
  timeEntryId?: string;
  approvedBy?: string;
  approvedAt?: string;
  hourlyRate?: number;
  estimatedHours?: number;
  customerId?: string;
  customerName?: string;
  invoiceId?: string;
  /** Link til tilbud når opgaven er oprettet fra et accepteret tilbud */
  offerId?: string;
  workOrderId?: string;
  workOrderNumber?: string;
  completedAt?: string;
}

export interface ServiceRecord {
  id: string;
  date: string;
  performedBy: string;
  equipmentType: EquipmentType;
  description: string;
  issues?: string;
  odometerReading?: number;
}

export interface LubricationRecord {
  id: string;
  date: string;
  performedBy: string;
  equipmentType: EquipmentType;
  notes?: string;
}

export interface MaintenanceSchedule {
  id: string;
  equipmentType: EquipmentType;
  taskDescription: string;
  interval: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly' | 'custom';
  intervalUnit?: string;
  customInterval?: number;
  nextDue?: string;
  lastPerformed?: string;
  intervalKm?: number;
}

export interface OilType {
  id: string;
  name: string;
  type: string;
  viscosity: string;
  specifications?: string | Record<string, string>;
  specification?: string;
  applicableEquipment?: EquipmentType[];
  lastChanged?: string;
  nextChange?: string;
  nextChangeDate?: string;
  quantity?: string;
  notes?: string;
}

export interface Document {
  id: string;
  title: string;
  fileName: string;
  fileUrl: string;
  fileType?: string;
  uploadedAt: string;
  uploadedBy?: string;
  size?: string;
  accessLevel?: 'public' | 'private' | 'restricted';
  authorizedRoles?: UserRole[];
  allowedRoles?: UserRole[];
  allowedUsers?: string[];
  url?: string;
  type?: 'manual' | 'service' | 'certification' | 'other' | 'folder' | 'image';
  description?: string;
  uploadDate?: string;
  accessPermissions?: UserRole[];
  viewRoles?: UserRole[];
  downloadRoles?: UserRole[];
  viewUsers?: string[];
  downloadUsers?: string[];
  /** Id på mappe som dokumentet tilhører. Kun for dokumenter, ikke mapper selv. */
  folderId?: string;
}

export interface Model3D {
  id: string;
  fileUrl: string;
  fileName: string;
  fileType: '3d-glb' | '3d-usdz';
  thumbnail?: string;
  thumbnailUrl?: string;
  type?: 'glb' | 'usdz'; // Legacy support
  file?: File; // Legacy support - File objects can't be serialized
}

// Legacy function - use createModel3DFromFile from utils/model3DUtils.ts instead
export const createModel3DFromFile = (file: File, thumbnailUrl?: string): Model3D => {
  const fileUrl = URL.createObjectURL(file);
  const fileName = file.name.toLowerCase();
  const fileType = fileName.endsWith('.glb') ? '3d-glb' : '3d-usdz';
  
  return {
    id: crypto.randomUUID(),
    fileUrl,
    fileName: file.name,
    fileType,
    thumbnail: thumbnailUrl,
    thumbnailUrl,
    type: fileName.endsWith('.glb') ? 'glb' : 'usdz',
    file
  };
};

export interface NavItem {
  title: string;
  href: string;
  icon?: React.ComponentType;
  disabled?: boolean;
  external?: boolean;
  label?: string;
  description?: string;
}

export interface SiteConfig {
  mainNav: NavItem[];
  sidebarNav: NavItem[];
}

export interface FilterOption {
  label: string;
  value: string;
}

export interface EquipmentSpecificInterval {
  equipmentType: EquipmentType;
  interval: number;
  unit: 'days' | 'weeks' | 'months';
  enabled?: boolean;
}

export interface NotificationSettings {
  email: boolean;
  sms: boolean;
  push: boolean;
  advanceNotice: number;
  advanceUnit: 'hours' | 'days' | 'weeks';
  emailNotifications?: boolean;
  serviceRemindersEnabled?: boolean;
  serviceReminderInterval?: string;
  serviceCustomInterval?: number;
  serviceIntervalUnit?: string;
  lubricationRemindersEnabled?: boolean;
  lubricationReminderInterval?: string;
  lubricationCustomInterval?: number;
  lubricationIntervalUnit?: string;
  daysBeforeDeadline?: number;
  serviceRecipients?: string[];
  lubricationRecipients?: string[];
  taskAssignments?: boolean;
  systemUpdates?: boolean;
  documentUploads?: boolean;
  equipmentSpecificIntervals?: EquipmentSpecificInterval[];
  maintenance?: boolean;
  tasks?: boolean;
  documents?: boolean;
}

export interface TimeEntry {
  id: string;
  machineId: string;
  taskId?: string;
  userId: string;
  userName: string;
  startTime: string;
  endTime?: string;
  duration?: number; // in minutes
  description: string;
  status: 'active' | 'draft' | 'completed' | 'approved' | 'rejected';
  /** Set when loaded from API; drives submit vs approve workflow. */
  approvalStatus?: string;
  equipmentType: EquipmentType;
  partsUsed?: Part[];
  partsRevision?: number;
  approvedBy?: string;
  approvedAt?: string;
  notes?: string;
  archived?: boolean;
  archivedAt?: string;
  archivedBy?: string;
  hourlyRateInternal?: number | null;
  hourlyRateCustomer?: number | null;
  invoices?: Array<{
    invoiceId: string;
    invoiceNumber?: string | null;
    status: string;
    kind?: string;
    releasedAt?: string | null;
  }>;
}

export type TimeEntryPeriod = 'week' | 'biweekly' | 'month';

export interface EmployeeTimeStats {
  userId: string;
  userName: string;
  role: string;
  totalMinutes: number;
  approvedMinutes: number;
  pendingMinutes: number;
  rejectedMinutes: number;
  entryCount: number;
  approvedCount: number;
  pendingCount: number;
  approvalRate: number;
  avgMinutesPerDay: number;
  machineBreakdown: { machineId: string; machineName: string; minutes: number }[];
}

export interface Part {
  id: string;
  /** Kobling til lagerpost når reservedelen er valgt fra lageret */
  inventoryPartId?: string;
  name: string;
  partNumber: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
}

export interface Invoice {
  id: string;
  customerId: string;
  customerName: string;
  date: string;
  dueDate: string;
  status: 'draft' | 'pending_approval' | 'finalized' | 'sent' | 'paid' | 'overdue' | 'void';
  items: InvoiceItem[];
  subtotal: number;
  vat: number;
  total: number;
  notes?: string;
  offerId?: string;
  taskId?: string;
  machineId?: string;
  createdAt: string;
  invoiceNumber?: string | null;
  kind?: 'invoice' | 'credit_note';
  creditsInvoiceId?: string | null;
  reviewNote?: string | null;
}

export interface InvoiceItem {
  id: string;
  type: 'time' | 'part' | 'service';
  description: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  timeEntryId?: string;
  partId?: string;
  inventoryPartId?: string;
  billableItemId?: string;
  source?: {
    sourceType?: string;
    sourceId?: string;
    timeEntryId?: string | null;
    stockMovementId?: string | null;
    timeEntryPartId?: string | null;
    saleLineId?: string | null;
    offerId?: string | null;
    movementSourceId?: string | null;
  } | null;
}

export interface PayrollEntry {
  id: string;
  userId: string;
  userName: string;
  period: string; // YYYY-MM
  regularHours: number;
  overtimeHours: number;
  status: 'draft' | 'approved' | 'exported';
  approvedBy?: string;
  approvedAt?: string;
  exportedAt?: string;
  notes?: string;
}

export type OfferStatus = 'draft' | 'sent' | 'accepted' | 'rejected';

export interface OfferItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
}

export interface OfferPart {
  id: string;
  inventoryPartId?: string;
  name: string;
  partNumber: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
}

export interface Offer {
  id: string;
  /** Menneskelæsbart tilbudsnummer f.eks. T-2024-0001 */
  offerNumber?: string;
  title: string;
  customerName: string;
  amount: number; // total, calculated from items + parts
  status: OfferStatus;
  validUntil: string; // ISO date string
  createdAt: string;
  updatedAt?: string;
  notes?: string;
  machineId?: string;
  machineName?: string;
  items: OfferItem[];
  parts?: OfferPart[];
  invoiceId?: string;
  /** Link til igangværende projekt/opgave når tilbud er accepteret */
  taskId?: string;
}

export interface InventoryPart {
  id: string;
  name: string;
  partNumber: string;
  quantity: number;
  quantityReserved?: number;
  availableQuantity?: number;
  minQuantity: number;
  unit: string;
  /** Salgspris pr. enhed (hvad kunden betaler / bruges i tilbud) */
  unitPrice: number;
  /** Indkøbspris pr. enhed (kostpris) */
  purchasePrice?: number;
  /** Avance i % pålagt indkøbsprisen for at nå salgsprisen */
  marginPercent?: number;
  /** Valgfri kategori til struktur (fx varegruppe eller reol) */
  category?: string;
  location?: string;
  machineIds: string[];
  notes?: string;
}

/** Registreret lager-afgang ved accepteret tilbud (til salgsstatistik pr. periode). */
export interface InventorySaleLine {
  id: string;
  occurredAt: string;
  inventoryPartId: string;
  partName: string;
  partNumber: string;
  quantity: number;
  unitSalePrice: number;
  lineTotal: number;
  /** Placering på varen på tidspunktet for salg */
  locationSnapshot?: string;
  source: 'offer' | 'direct';
  offerId?: string;
}

export interface InventoryMovement {
  id: string;
  inventoryPartId: string;
  type: string;
  quantityDelta: number;
  quantityAfter: number;
  sourceType?: string;
  sourceId?: string;
  note?: string;
  occurredAt: string;
}

export interface InventoryReservation {
  id: string;
  inventoryPartId: string;
  quantity: number;
  status: string;
  note?: string;
  createdAt: string;
  releasedAt?: string | null;
}

// E-Learning Types
export type TruckBrand = 'Scania' | 'Volvo' | 'Mercedes' | 'Other';
export type TruckType = 'tractor' | 'crane_with_lad' | 'hooklift' | 'zepro_lift' | 'garbage_truck' | 'water_truck' | 'sludge_sucker' | 'other';
export type EquipmentAttachment = 'crane' | 'winch' | 'boat_supports' | 'load_extender' | 'outriggers' | 'other';
export type ChecklistFrequency = 'daily' | 'weekly' | 'monthly';

export interface Video {
  id: string;
  title: string;
  description?: string;
  videoUrl: string;
  thumbnailUrl?: string;
  duration?: number; // in seconds
  category: string; // e.g., 'crane', 'sideloader', 'truck_checks'
  subCategory?: string; // e.g., 'unpacking', 'packing', 'outriggers', 'winch'
  equipmentAttachment?: EquipmentAttachment[];
  truckBrands?: TruckBrand[];
  truckTypes?: TruckType[];
  machineIds?: string[]; // Linked to specific machines
  createdAt: string;
  updatedAt?: string;
  createdBy?: string;
  order?: number; // For ordering videos in a course
}

export interface Course {
  id: string;
  title: string;
  description?: string;
  videos: Video[];
  category: string;
  machineIds?: string[]; // Linked to specific machines
  equipmentAttachments?: EquipmentAttachment[];
  truckBrands?: TruckBrand[];
  truckTypes?: TruckType[];
  createdAt: string;
  updatedAt?: string;
  createdBy?: string;
}

export interface ChecklistItem {
  id: string;
  title: string;
  description?: string;
  frequency: ChecklistFrequency;
  order: number;
}

export interface MachineChecklist {
  id: string;
  machineId: string;
  machineName: string;
  dailyChecks: ChecklistItem[];
  weeklyChecks: ChecklistItem[];
  monthlyChecks: ChecklistItem[];
  createdAt: string;
  updatedAt?: string;
}

export interface VideoProgress {
  id: string;
  userId: string;
  userName: string;
  videoId: string;
  videoTitle: string;
  watchedAt: string;
  progress: number; // 0-100 percentage
  completed: boolean;
  lastPosition?: number; // Last watched position in seconds
}

export interface Approval {
  id: string;
  userId: string; // The driver being approved
  userName: string;
  machineId: string;
  machineName: string;
  approvedBy: string; // Admin/manager/colleague who approved
  approvedByName: string;
  approvedAt: string;
  notes?: string;
  videoIds?: string[]; // Videos that were required for approval
  status: 'pending' | 'approved' | 'rejected';
}
