// The only data that can ever leave through the public QR endpoint.
const PUBLIC_FIELDS = [
  "name",
  "category",
  "manufacturer",
  "model",
  "year",
  "serialNumber",
  "identificationNumbers",
  "specifications",
  "equipment",
  "images",
];

const DEFAULT_PUBLIC_FIELDS = ["name", "category", "manufacturer", "model", "year"];

const IDENTIFICATION_KEYS = ["vin", "chassisNumber", "registrationNumber", "fleetNumber", "assetNumber", "containerNumber"];

const SPECIFICATION_KEYS = [
  "power",
  "displacement",
  "fuelType",
  "emissionClass",
  "transmission",
  "axleConfiguration",
  "maxWeight",
  "ownWeight",
  "payload",
  "liftingCapacity",
  "liftingMoment",
  "reach",
  "liftingHeight",
  "pullingForce",
  "cableLength",
  "length",
  "width",
  "height",
  "volume",
];

const EQUIPMENT_TYPES = ["engine", "crane", "winch", "hooklift", "gearbox", "hydraulics", "refrigeration", "other"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : undefined);
const year = (v) => (Number.isInteger(v) && v >= 1900 && v <= 2100 ? v : undefined);

const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

// Copies only known keys with scalar string values, even if the stored JSON holds more.
const pickText = (source, keys) => {
  if (!isObject(source)) return undefined;
  const out = compact(Object.fromEntries(keys.map((k) => [k, Object.hasOwn(source, k) ? text(source[k]) : undefined])));
  return Object.keys(out).length ? out : undefined;
};

const sanitizeFields = (fields) => PUBLIC_FIELDS.filter((f) => Array.isArray(fields) && fields.includes(f));

const buildEquipment = (items, allowed) => {
  if (!Array.isArray(items)) return undefined;
  const out = items
    .filter((e) => isObject(e) && EQUIPMENT_TYPES.includes(e.type))
    .slice(0, 20)
    .map((e) =>
      compact({
        type: e.type,
        label: text(e.label),
        manufacturer: text(e.manufacturer),
        model: text(e.model),
        year: year(e.year),
        serialNumber: allowed.has("serialNumber") ? text(e.serialNumber) : undefined,
        specifications: pickText(e.specifications, SPECIFICATION_KEYS),
      })
    );
  return out.length ? out : undefined;
};

const buildPublicMachine = ({ machine, profile, images = [], fields }) => {
  const allowed = new Set(sanitizeFields(fields));
  const values = {
    name: () => text(profile.publicName) || text(machine.name),
    category: () => text(profile.category),
    manufacturer: () => text(machine.brand),
    model: () => text(machine.model),
    year: () => year(profile.year),
    serialNumber: () => text(machine.serialNumber),
    identificationNumbers: () => pickText(profile.identificationNumbers, IDENTIFICATION_KEYS),
    specifications: () => pickText(profile.specifications, SPECIFICATION_KEYS),
    equipment: () => buildEquipment(profile.equipment, allowed),
    images: () =>
      images.length ? images.map((i) => compact({ id: i.id, caption: text(i.caption) })) : undefined,
  };
  return compact(Object.fromEntries([...allowed].map((f) => [f, values[f]()])));
};

module.exports = {
  PUBLIC_FIELDS,
  DEFAULT_PUBLIC_FIELDS,
  IDENTIFICATION_KEYS,
  SPECIFICATION_KEYS,
  EQUIPMENT_TYPES,
  sanitizeFields,
  buildPublicMachine,
};
