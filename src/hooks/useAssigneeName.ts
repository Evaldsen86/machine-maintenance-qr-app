import { useEffect, useState } from 'react';
import { mockUsers } from '@/data/mockData';
import { apiRequest, isApiConfigured } from '@/lib/apiClient';
import { roleCodes } from '@/lib/mapApiUser';

export interface CompanyAssignee {
  id: string;
  name: string;
  role: string;
  email: string;
}

type ApiUserRow = {
  id: string;
  fullName?: string;
  email?: string;
  status?: string;
  roles?: Array<string | { code?: string }>;
};

let apiUsers: Promise<ApiUserRow[]> | null = null;

const loadApiUsers = (): Promise<ApiUserRow[]> => {
  if (!apiUsers) {
    apiUsers = apiRequest<{ data: ApiUserRow[] }>('/users')
      .then((res) => (res.data || []).filter((row) => row.id && (!row.status || row.status === 'active')))
      .catch(() => {
        apiUsers = null;
        return [];
      });
  }
  return apiUsers;
};

const ASSIGNABLE_ROLES = ['driver', 'mechanic', 'technician', 'blacksmith', 'admin'];

const toCompanyAssignee = (row: ApiUserRow): CompanyAssignee => {
  const codes = roleCodes(row.roles);
  const role = codes.find((code) => ASSIGNABLE_ROLES.includes(code)) || codes[0] || 'technician';
  return {
    id: row.id,
    name: row.fullName || row.id,
    role,
    email: row.email || '',
  };
};

/** Company users the task edit dialog offers. Demo mode keeps the caller's local list. */
export const useCompanyAssignees = (enabled: boolean): CompanyAssignee[] => {
  const [users, setUsers] = useState<CompanyAssignee[]>([]);

  useEffect(() => {
    if (!enabled) {
      setUsers([]);
      return;
    }
    let cancelled = false;
    loadApiUsers().then((rows) => {
      if (!cancelled) setUsers(rows.map(toCompanyAssignee));
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return users;
};

const localNames = (): Map<string, string> => {
  try {
    const stored = localStorage.getItem('users');
    const parsed = stored ? JSON.parse(stored) : mockUsers;
    const users = Array.isArray(parsed) ? parsed : mockUsers;
    return new Map(
      users
        .filter((user: { id?: string; name?: string }) => user?.id && user?.name)
        .map((user: { id: string; name: string }) => [user.id, user.name])
    );
  } catch {
    return new Map(mockUsers.map((user) => [user.id, user.name]));
  }
};

const loadApiNames = (): Promise<Map<string, string>> =>
  loadApiUsers().then((rows) => new Map(rows.map((row) => [row.id, row.fullName || row.id])));

/** Resolves a task assignee id to a display name. API mode uses company users. */
export const useAssigneeName = (): ((userId: string) => string) => {
  const apiMode = isApiConfigured();
  const [names, setNames] = useState<Map<string, string>>(() => (apiMode ? new Map() : localNames()));

  useEffect(() => {
    if (!apiMode) {
      setNames(localNames());
      return;
    }
    let cancelled = false;
    loadApiNames().then((map) => {
      if (!cancelled) setNames(map);
    });
    return () => {
      cancelled = true;
    };
  }, [apiMode]);

  return (userId: string) => names.get(userId) || userId;
};
