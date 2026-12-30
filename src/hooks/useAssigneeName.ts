import { useEffect, useState } from 'react';
import { mockUsers } from '@/data/mockData';
import { apiRequest, isApiConfigured } from '@/lib/apiClient';

let apiNames: Promise<Map<string, string>> | null = null;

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

const loadApiNames = (): Promise<Map<string, string>> => {
  if (!apiNames) {
    apiNames = apiRequest<{ data: Array<{ id: string; fullName?: string }> }>('/users')
      .then((res) => new Map((res.data || []).filter((row) => row.id).map((row) => [row.id, row.fullName || row.id])))
      .catch(() => {
        apiNames = null;
        return new Map<string, string>();
      });
  }
  return apiNames;
};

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
