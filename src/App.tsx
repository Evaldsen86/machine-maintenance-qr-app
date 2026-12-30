import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from './hooks/useAuth';
import Index from "./pages/Index";
import Dashboard from "./pages/Dashboard";
import MachineDetail from "./pages/MachineDetail";
import CustomersWorkOrders from "./pages/CustomersWorkOrders";
import Profile from "./pages/Profile";
import NotFound from "./pages/NotFound";
import Settings from "./pages/Settings";
import AddMachine from "./pages/AddMachine";
import UserManagement from "./pages/UserManagement";
import Elearning from "./pages/Elearning";
import Inventory from "./pages/Inventory";
import Invoices from "./pages/Invoices";
import Archive from "./pages/Archive";
import TimeRegistration from "./pages/TimeRegistration";
import Payroll from "./pages/Payroll";
import ServerSettings from "./pages/ServerSettings";
import Automation from "./pages/Automation";
import PublicQr from "./pages/PublicQr";
import ServerUsers from "./pages/ServerUsers";
import AuditLog from "./pages/AuditLog";
import ChangePassword from "./pages/ChangePassword";
import { useState } from "react";
import Navbar from "@/components/Navbar";
import { isApiConfigured } from "@/lib/apiClient";
import { isDemoMode } from "@/lib/appMode";
import { PUBLIC_QR_PREFIX } from "@/lib/publicQr";
import { canAccessInvoices } from "@/utils/rolePermissions";

// Create a query client with better config for offline/local storage use cases
const createQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 300000, // 5 minutes
      gcTime: 3600000, // 1 hour - replacing cacheTime which is deprecated
      refetchOnMount: false,
      refetchOnReconnect: true,
    },
  },
});

const ProtectedRoute = ({ children, allowPasswordChange = false }: { children: React.ReactNode; allowPasswordChange?: boolean }) => {
  const { isAuthenticated, isLoading, mustChangePassword } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <p className="p-8 text-center text-muted-foreground">Indlæser…</p>;
  }
  if (!isAuthenticated) {
    return <Navigate to="/" replace />;
  }
  if (mustChangePassword && !allowPasswordChange && location.pathname !== '/skift-adgangskode') {
    return <Navigate to="/skift-adgangskode" replace />;
  }
  return <>{children}</>;
};

const RoleRoute = ({ allowed, children }: { allowed: boolean; children: React.ReactNode }) => (
  <ProtectedRoute>{allowed ? children : <Navigate to="/dashboard" replace />}</ProtectedRoute>
);

const AdminRoute = ({ children }: { children: React.ReactNode }) => (
  <RoleRoute allowed={useAuth().hasPermission('admin')}>{children}</RoleRoute>
);

// Inventory route - lagermand, leader, admin
const InventoryRoute = ({ children }: { children: React.ReactNode }) => (
  <RoleRoute allowed={useAuth().hasPermission('lagermand')}>{children}</RoleRoute>
);

const InvoiceRoute = ({ children }: { children: React.ReactNode }) => (
  <RoleRoute allowed={canAccessInvoices(useAuth().user?.role)}>{children}</RoleRoute>
);

// With a backend, only screens backed by the API are available.
const ServerRoutes = () => {
  const { user, hasPermission } = useAuth();
  return (
    <Routes>
      <Route path="/" element={<Index />} />
      <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
      <Route path="/kunder" element={<ProtectedRoute><CustomersWorkOrders /></ProtectedRoute>} />
      <Route path="/machine/:id" element={<ProtectedRoute><MachineDetail /></ProtectedRoute>} />
      <Route path="/add-machine" element={
        <RoleRoute allowed={hasPermission('admin') || Boolean(user?.capabilities?.manageMachines)}>
          <AddMachine />
        </RoleRoute>
      } />
      <Route path="/settings" element={
        <RoleRoute allowed={hasPermission('admin') || Boolean(user?.capabilities?.managePublicQr) || Boolean(user?.capabilities?.manageRates)}>
          <ServerSettings />
        </RoleRoute>
      } />
      <Route path="/automation" element={
        <RoleRoute allowed={Boolean(user?.capabilities?.readAutomation)}>
          <Automation />
        </RoleRoute>
      } />
      <Route path="/user-management" element={
        <RoleRoute allowed={Boolean(user?.capabilities?.manageUsers) || hasPermission('admin')}>
          <ServerUsers />
        </RoleRoute>
      } />
      <Route path="/revisionslog" element={
        <RoleRoute allowed={hasPermission('admin')}>
          <AuditLog />
        </RoleRoute>
      } />
      <Route path="/skift-adgangskode" element={
        <ProtectedRoute allowPasswordChange>
          <ChangePassword />
        </ProtectedRoute>
      } />
      <Route path="/tidsregistrering" element={
        <ProtectedRoute>
          <TimeRegistration />
        </ProtectedRoute>
      } />
      <Route path="/lon" element={
        <RoleRoute allowed={Boolean(user?.capabilities?.exportPayroll) || hasPermission('admin')}>
          <Payroll />
        </RoleRoute>
      } />
      <Route path="/inventory" element={
        <RoleRoute allowed={Boolean(user?.capabilities?.manageInventory) || hasPermission('lagermand')}>
          <Inventory />
        </RoleRoute>
      } />
      <Route path="/invoices" element={
        <RoleRoute allowed={Boolean(user?.capabilities?.readInvoices) || canAccessInvoices(user?.role)}>
          <Invoices />
        </RoleRoute>
      } />
      <Route path="/arkiv" element={
        <RoleRoute allowed={Boolean(user?.capabilities?.readInvoices) || canAccessInvoices(user?.role)}>
          <Archive />
        </RoleRoute>
      } />
      <Route path="*" element={<ProtectedRoute><Navigate to="/dashboard" replace /></ProtectedRoute>} />
    </Routes>
  );
};

const DemoRoutes = () => (
  <Routes>
      <Route path="/" element={<Index />} />
      <Route path="/dashboard" element={
        <ProtectedRoute>
          <Dashboard />
        </ProtectedRoute>
      } />
      <Route path="/kunder" element={
        <ProtectedRoute>
          <CustomersWorkOrders />
        </ProtectedRoute>
      } />
      <Route path="/machine/:id" element={
        <ProtectedRoute>
          <MachineDetail />
        </ProtectedRoute>
      } />
      <Route path="/profile" element={
        <ProtectedRoute>
          <Profile />
        </ProtectedRoute>
      } />
      <Route path="/add-machine" element={
        <AdminRoute>
          <AddMachine />
        </AdminRoute>
      } />
      <Route path="/user-management" element={
        <AdminRoute>
          <UserManagement />
        </AdminRoute>
      } />
      <Route path="/revisionslog" element={
        <AdminRoute>
          <AuditLog />
        </AdminRoute>
      } />
      <Route path="/inventory" element={
        <InventoryRoute>
          <Inventory />
        </InventoryRoute>
      } />
      <Route path="/invoices" element={
        <InvoiceRoute>
          <Invoices />
        </InvoiceRoute>
      } />
      <Route path="/arkiv" element={
        <InvoiceRoute>
          <Archive />
        </InvoiceRoute>
      } />
      <Route path="/tidsregistrering" element={
        <ProtectedRoute>
          <TimeRegistration />
        </ProtectedRoute>
      } />
      <Route path="/settings" element={
        <AdminRoute>
          <Settings />
        </AdminRoute>
      } />
      <Route path="/elearning" element={
        <ProtectedRoute>
          <Elearning />
        </ProtectedRoute>
      } />
      <Route path="/elearning/machine/:id" element={
        <ProtectedRoute>
          <Elearning />
        </ProtectedRoute>
      } />
      <Route path="*" element={<NotFound />} />
  </Routes>
);

const AppShell = () => {
  const { pathname } = useLocation();

  // The public QR page has its own layout, outside the internal navigation.
  if (pathname.startsWith(PUBLIC_QR_PREFIX)) {
    return (
      <Routes>
        <Route path="/q/:token" element={<PublicQr />} />
        <Route path="*" element={<PublicQr />} />
      </Routes>
    );
  }

  return (
    <>
      <Navbar />
      {isDemoMode && !isApiConfigured() ? <DemoRoutes /> : <ServerRoutes />}
    </>
  );
};

const App = () => {
  // Create a new QueryClient instance for better stability across page refreshes
  const [queryClient] = useState(() => createQueryClient());

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <AppShell />
        </TooltipProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
};

export default App;
