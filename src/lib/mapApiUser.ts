import { Capabilities, User, UserRole } from '@/types';

export interface ApiUser {
  id: string;
  email: string;
  fullName: string;
  isCompanyAdmin: boolean;
  mustChangePassword?: boolean;
  roles?: Array<string | { code?: string }>;
  capabilities?: Capabilities;
}

/** Built-in backend role codes, highest privilege first. */
export const BACKEND_ROLES: UserRole[] = [
  'admin',
  'leader',
  'finance',
  'lagermand',
  'technician',
  'blacksmith',
  'mechanic',
  'driver',
];

const ROLE_PRIORITY: UserRole[] = [...BACKEND_ROLES, 'customer', 'guest'];

export const roleCodes = (roles?: Array<string | { code?: string }>): string[] =>
  (roles || [])
    .map((role) => (typeof role === 'string' ? role : role.code || ''))
    .filter(Boolean);

export const mapApiUser = (apiUser: ApiUser): User => {
  const roles = roleCodes(apiUser.roles);
  const role: UserRole =
    apiUser.isCompanyAdmin || roles.includes('admin')
      ? 'admin'
      : ROLE_PRIORITY.find((candidate) => roles.includes(candidate)) || 'viewer';

  return {
    id: apiUser.id,
    name: apiUser.fullName,
    email: apiUser.email,
    role,
    profileImage: null,
    capabilities: apiUser.capabilities,
    mustChangePassword: Boolean(apiUser.mustChangePassword),
  };
};
