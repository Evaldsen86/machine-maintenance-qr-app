import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { Capabilities, User, UserRole } from '@/types';
import { toast } from "@/components/ui/use-toast";
import {
  apiRequest,
  ApiClientError,
  isApiConfigured,
  refreshSession,
  SESSION_EXPIRED_EVENT,
  setAccessToken,
} from '@/lib/apiClient';
import { isDemoMode } from '@/lib/appMode';

interface AuthContextType {
  user: User | null;
  login: (email: string, password: string, companySlug?: string) => Promise<boolean>;
  logout: () => Promise<void>;
  isAuthenticated: boolean;
  isLoading: boolean;
  mustChangePassword: boolean;
  hasPermission: (role: UserRole) => boolean;
  canEditMachine: (machineEditPermissions?: UserRole[]) => boolean;
  canAddServiceRecord: () => boolean;
  canMarkLubrication: () => boolean;
  canAddNotes: () => boolean;
  canUploadDocuments: () => boolean;
  canManageUsers: () => boolean;
  canAddTask: () => boolean;
  updateUserProfile: (updatedUser: Partial<User>) => void;
  markPasswordChanged: () => void;
}

interface ApiUser {
  id: string;
  email: string;
  fullName: string;
  isCompanyAdmin: boolean;
  mustChangePassword?: boolean;
  roles?: string[];
  capabilities?: Capabilities;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const ROLE_PRIORITY: UserRole[] = ['admin', 'leader', 'finance', 'lagermand', 'technician', 'blacksmith', 'mechanic', 'driver', 'customer', 'guest'];

const toUser = (apiUser: ApiUser): User => ({
  id: apiUser.id,
  name: apiUser.fullName,
  email: apiUser.email,
  role: apiUser.isCompanyAdmin ? 'admin' : ROLE_PRIORITY.find((r) => apiUser.roles?.includes(r)) || 'viewer',
  profileImage: null,
  capabilities: apiUser.capabilities,
  mustChangePassword: Boolean(apiUser.mustChangePassword),
});

const readDemoUser = (): User | null => {
  if (!isDemoMode) return null;
  try {
    const stored = localStorage.getItem('user');
    return stored ? JSON.parse(stored) : null;
  } catch {
    localStorage.removeItem('user');
    return null;
  }
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(readDemoUser);
  const [isLoading, setIsLoading] = useState<boolean>(() => isApiConfigured());
  const isAuthenticated = user !== null;
  const mustChangePassword = Boolean(user?.mustChangePassword);

  const clearSession = useCallback(() => {
    setUser(null);
    localStorage.removeItem('user');
    localStorage.removeItem('maskiina_access_token');
    setAccessToken(null);
  }, []);

  useEffect(() => {
    if (isDemoMode) return;
    localStorage.removeItem('user');
    localStorage.removeItem('maskiina_access_token');
    window.addEventListener(SESSION_EXPIRED_EVENT, clearSession);
    const publicPage = window.location.pathname.startsWith('/q/');
    const signedInHint = document.cookie.split(';').some((part) => part.trim().startsWith('maskiina_signed_in='));
    if (isApiConfigured() && (!publicPage || signedInHint)) {
      refreshSession()
        .then(async (ok) => {
          if (!ok) return;
          const result = await apiRequest<{ user: ApiUser }>('/auth/me');
          setUser(toUser(result.user));
        })
        .catch((error) => {
          if (error instanceof ApiClientError && error.status === 401) clearSession();
        })
        .finally(() => setIsLoading(false));
    } else {
      setIsLoading(false);
    }
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, clearSession);
  }, [clearSession]);

  const welcome = (next: User) => {
    setUser(next);
    toast({ title: "Logget ind", description: `Velkommen, ${next.name}!` });
    return true;
  };

  const fail = (description: string) => {
    toast({ variant: "destructive", title: "Fejl ved login", description });
    return false;
  };

  const login = async (email: string, _password: string, companySlug?: string): Promise<boolean> => {
    if (isApiConfigured()) {
      try {
        const result = await apiRequest<{ token: string; user: ApiUser }>("/auth/login", {
          method: "POST",
          body: { email, password: _password, companySlug: companySlug || "default-company" },
          auth: false,
        });
        setAccessToken(result.token);
        return welcome(toUser(result.user));
      } catch (error) {
        if (error instanceof ApiClientError) {
          if (error.status === 429) return fail("For mange forsøg. Vent et kvarter og prøv igen.");
          if (error.status === 400 || error.status === 401) return fail("Ugyldige loginoplysninger. Prøv igen.");
        }
        return fail("Kunne ikke få forbindelse til serveren. Prøv igen senere.");
      }
    }

    if (import.meta.env.DEV && isDemoMode) {
      const { findDemoUser } = await import('@/demo/demoAuth');
      const demoUser = findDemoUser(email);
      if (!demoUser) return fail("Ugyldige loginoplysninger. Prøv igen.");
      localStorage.setItem('user', JSON.stringify(demoUser));
      return welcome(demoUser);
    }

    return fail("Login er ikke konfigureret. Kontakt systemadministratoren.");
  };

  const logout = async () => {
    if (isApiConfigured()) {
      try {
        await apiRequest("/auth/logout", { method: "POST", body: {}, auth: false, retryOnUnauthorized: false });
      } catch {
        // The browser session is cleared even if the server call fails.
      }
    }
    clearSession();
    toast({
      title: "Logget ud",
      description: "Du er nu logget ud af systemet.",
    });
  };

  const hasPermission = (minRole: UserRole): boolean => {
    if (!user) return false;

    const roleHierarchy: Record<UserRole, number> = {
      'viewer': 1,
      'customer': 1,
      'driver': 2,
      'mechanic': 3,
      'technician': 4,
      'blacksmith': 4,
      'lagermand': 5,
      'leader': 5,
      'finance': 5,
      'admin': 6,
      'guest': 1
    };

    return roleHierarchy[user.role] >= roleHierarchy[minRole];
  };

  const canManageUsers = () => user?.role === 'admin' || Boolean(user?.capabilities?.manageUsers);

  const canEditMachine = (machineEditPermissions?: UserRole[]) => {
    if (!user) return false;
    if (user.role === 'admin') return true;
    if (machineEditPermissions && machineEditPermissions.includes(user.role)) {
      return true;
    }
    return false;
  };

  const canAddServiceRecord = (): boolean => {
    return isAuthenticated && (hasPermission('mechanic') || hasPermission('technician') || hasPermission('blacksmith'));
  };

  const canMarkLubrication = (): boolean => {
    return isAuthenticated && (hasPermission('driver') || hasPermission('mechanic') || hasPermission('technician') || hasPermission('blacksmith'));
  };

  const canAddNotes = (): boolean => {
    return isAuthenticated && (hasPermission('driver') || hasPermission('mechanic') || hasPermission('technician') || hasPermission('blacksmith'));
  };

  const canUploadDocuments = (): boolean => {
    return isAuthenticated && (hasPermission('mechanic') || hasPermission('technician') || hasPermission('blacksmith') || hasPermission('admin'));
  };

  const canAddTask = (): boolean => {
    return isAuthenticated && (hasPermission('mechanic') || hasPermission('technician') || hasPermission('admin'));
  };

  const updateUserProfile = (updatedUser: Partial<User>) => {
    if (!user || !isDemoMode) return;

    const newUser = { ...user, ...updatedUser };
    setUser(newUser);
    localStorage.setItem('user', JSON.stringify(newUser));

    toast({
      title: "Profil opdateret",
      description: "Dine profiloplysninger er blevet opdateret.",
    });
  };

  const markPasswordChanged = () => {
    setUser((current) => (current ? { ...current, mustChangePassword: false } : current));
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        login,
        logout,
        isAuthenticated,
        isLoading,
        mustChangePassword,
        hasPermission,
        canEditMachine,
        canAddServiceRecord,
        canMarkLubrication,
        canAddNotes,
        canUploadDocuments,
        canManageUsers,
        canAddTask,
        updateUserProfile,
        markPasswordChanged,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth skal bruges inden for en AuthProvider');
  }
  return context;
};
