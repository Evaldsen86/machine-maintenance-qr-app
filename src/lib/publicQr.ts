import { apiRequest, getApiBaseUrl } from '@/lib/apiClient';

export const PUBLIC_QR_PREFIX = '/q/';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const isPublicToken = (value: string | undefined): value is string => Boolean(value && TOKEN.test(value));

/** Extracts the token from a scanned or pasted public QR link. The host is ignored; we always stay on this app. */
export const parsePublicQrToken = (input: string): string | null => {
  const value = input.trim();
  if (isPublicToken(value)) return value;
  try {
    const url = new URL(value, 'http://local');
    if (!/^https?:$/.test(url.protocol)) return null;
    const match = url.pathname.match(/^\/q\/([A-Za-z0-9_-]{43})\/?$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
};

export type KeyValues = Record<string, string>;

export interface PublicEquipment {
  type: string;
  label?: string;
  manufacturer?: string;
  model?: string;
  year?: number;
  serialNumber?: string;
  specifications?: KeyValues;
}

export interface PublicImage {
  id: string;
  caption?: string | null;
}

export interface PublicMachine {
  name?: string;
  category?: string;
  manufacturer?: string;
  model?: string;
  year?: number;
  serialNumber?: string;
  identificationNumbers?: KeyValues;
  specifications?: KeyValues;
  equipment?: PublicEquipment[];
  images?: PublicImage[];
}

export interface PublicQrSettings {
  enabled: boolean;
  publicFields: string[];
  catalog: { fields: string[]; identificationKeys: string[]; specificationKeys: string[]; equipmentTypes: string[] };
}

export interface PublicProfile {
  isPublished: boolean;
  approvedAt?: string | null;
  publicName: string;
  category: string;
  year: number | null;
  identificationNumbers: KeyValues;
  specifications: KeyValues;
  equipment: PublicEquipment[];
}

export interface ProfileResponse {
  profile: PublicProfile;
  images: PublicImage[];
  settings: PublicQrSettings;
  preview: PublicMachine;
}

export interface ServerQrCode {
  id: string;
  machineId: string;
  status: 'active' | 'revoked' | 'expired';
  isPublic: boolean;
  publicUrl: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface ServerMachine {
  id: string;
  name: string;
  model: string;
  brand: string | null;
  serialNumber: string;
  status: string;
  description: string | null;
  locationName: string | null;
}

export interface ServerTimeEntry {
  id: string;
  startTime: string;
  durationMinutes: number | null;
  description: string;
  status: string;
  user?: { fullName: string };
}

export const api = async <T,>(path: string, method = 'GET', body?: unknown): Promise<T> =>
  (await apiRequest<{ data: T }>(path, { method, body })).data;

export const fetchPublicMachine = async (token: string): Promise<PublicMachine> =>
  (await apiRequest<{ data: PublicMachine }>(`/public/qr/${token}`, { auth: false, cache: 'no-store', credentials: 'omit' })).data;

export const publicImageUrl = (token: string, id: string) => `${getApiBaseUrl()}/public/qr/${token}/images/${id}`;

export const LABELS: Record<string, string> = {
  name: 'Navn',
  category: 'Type',
  manufacturer: 'Producent',
  model: 'Model',
  year: 'Årgang',
  serialNumber: 'Serienummer',
  identificationNumbers: 'Identifikationsnumre',
  specifications: 'Tekniske specifikationer',
  equipment: 'Monteret udstyr',
  images: 'Billeder',
  vin: 'Stelnummer (VIN)',
  chassisNumber: 'Chassisnummer',
  registrationNumber: 'Registreringsnummer',
  fleetNumber: 'Flådenummer',
  assetNumber: 'Aktivnummer',
  containerNumber: 'Containernummer',
  power: 'Effekt',
  displacement: 'Slagvolumen',
  fuelType: 'Brændstof',
  emissionClass: 'Euronorm',
  transmission: 'Gearkasse',
  axleConfiguration: 'Akselkonfiguration',
  maxWeight: 'Totalvægt',
  ownWeight: 'Egenvægt',
  payload: 'Nyttelast',
  liftingCapacity: 'Løftekapacitet',
  liftingMoment: 'Løftemoment',
  reach: 'Rækkevidde',
  liftingHeight: 'Løftehøjde',
  pullingForce: 'Trækkraft',
  cableLength: 'Wirelængde',
  length: 'Længde',
  width: 'Bredde',
  height: 'Højde',
  volume: 'Volumen',
  engine: 'Motor',
  crane: 'Kran',
  winch: 'Spil',
  hooklift: 'Kroghejs',
  gearbox: 'Gearkasse',
  hydraulics: 'Hydraulik',
  refrigeration: 'Køleanlæg',
  other: 'Andet udstyr',
};

export const label = (key: string) => LABELS[key] || key;
