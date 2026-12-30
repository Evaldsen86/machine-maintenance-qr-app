import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { Capabilities, User, UserRole } from '@/types';
import { toast } from "@/components/ui/use-toast";
import {
  apiRequest,
  ApiClientError,
  getAccessToken,
  isApiConfigured,
  SESSION_EXPIRED_EVENT,
  setAccessToken,
} from '@/lib/apiClient';
import { isDemoMode } from '@/lib/appMode';

interface AuthContextType {
  user: User | null;
  login: (email: string, password: string) => Promise<boolean>;
  logout: () => void;
  isAuthenticated: boolean;
  isLoading: boolean;
  hasPermission: (role: UserRole) => boolean;
  canEditMachine: (machineEditPermissions?: UserRole[]) => boolean;
  canAddServiceRecord: () => boolean;
  canMarkLubrication: () => boolean;
  canAddNotes: () => boolean;
  canUploadDocuments: () => boolean;
  canManageUsers: () => boolean;
  canAddTask: () => boolean;
  updateUserProfile: (updatedUser: Partial<User>) => void;
}

interface ApiUser {
  id: string;
  email: string;
  fullName: string;
  isCompanyAdmin: boolean;
  roles?: string[];
  capabilities?: Capabilities;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const ROLE_PRIORITY: UserRole[] = ['admin', 'leader', 'lagermand', 'technician', 'blacksmith', 'mechanic', 'driver', 'customer', 'guest'];

const toUser = (apiUser: ApiUser): User => ({
  id: apiUser.id,
  name: apiUser.fullName,
  email: apiUser.email,
  role: apiUser.isCompanyAdmin ? 'admin' : ROLE_PRIORITY.find((r) => apiUser.roles?.includes(r)) || 'viewer',
  profileImage: null,
  capabilities: apiUser.capabilities,
});

// Only demo mode trusts a user stored in the browser.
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
  const [isLoading, setIsLoading] = useState<boolean>(() => isApiConfigured() && Boolean(getAccessToken()));
  const isAuthenticated = user !== null;

  const clearSession = useCallback(() => {
    setUser(null);
    localStorage.removeItem('user');
    setAccessToken(null);
  }, []);

  useEffect(() => {
    if (isDemoMode) return;
    localStorage.removeItem('user');
    window.addEventListener(SESSION_EXPIRED_EVENT, clearSession);
    if (isApiConfigured() && getAccessToken()) {
      apiRequest<{ user: ApiUser }>('/auth/me')
        .then((result) => setUser(toUser(result.user)))
        .catch((error) => {
          if (error instanceof ApiClientError && error.status === 401) clearSession();
        })
        .finally(() => setIsLoading(false));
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

  const login = async (email: string, _password: string): Promise<boolean> => {
    if (isApiConfigured()) {
      try {
        const result = await apiRequest<{ token: string; user: ApiUser }>("/auth/login", {
          method: "POST",
          body: { email, password: _password },
          auth: false,
        });
        setAccessToken(result.token);
        return welcome(toUser(result.user));
      } catch (error) {
        // A failed server login never falls back to a local session.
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

  const logout = () => {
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
      'admin': 6,
      'guest': 1
    };
    
    return roleHierarchy[user.role] >= roleHierarchy[minRole];
  };

  const canManageUsers = () => {
    return user?.role === 'admin';
  };

  const canAddMachine = () => {
    return user?.role === 'admin' || user?.role === 'mechanic';
  };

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

  return (
    <AuthContext.Provider
      value={{
        user,
        login,
        logout,
        isAuthenticated,
        isLoading,
        hasPermission,
        canEditMachine,
        canAddServiceRecord,
        canMarkLubrication,
        canAddNotes,
        canUploadDocuments,
        canManageUsers,
        canAddTask,
        updateUserProfile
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
