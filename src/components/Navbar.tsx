import React, { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from "@/components/ui/button";
import { 
  Sheet, 
  SheetContent, 
  SheetHeader, 
  SheetTitle, 
  SheetTrigger,
  SheetClose
} from "@/components/ui/sheet";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { 
  DropdownMenu, 
  DropdownMenuContent, 
  DropdownMenuItem, 
  DropdownMenuLabel, 
  DropdownMenuSeparator, 
  DropdownMenuTrigger 
} from "@/components/ui/dropdown-menu";
import { 
  Menu, 
  Home, 
  QrCode, 
  Settings, 
  LogOut, 
  User,
  UserCog,
  FilePlus,
  FileText,
  GraduationCap,
  Package,
  Archive,
  Clock,
  Zap,
  Users,
  Wallet,
  ScrollText
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { canRegisterTime as demoCanRegisterTime, canAccessInventory as demoCanAccessInventory, canAccessInvoices as demoCanAccessInvoices } from '@/utils/rolePermissions';
import { isDemoMode } from '@/lib/appMode';
import { useIsMobile } from '@/hooks/use-mobile';
import QRScanner from './QRScanner';
import NotificationBell from './NotificationBell';
import { isApiConfigured } from '@/lib/apiClient';

// Time registration, inventory and invoices are available in API mode too.
const canRegisterTime = (role?: string) => demoCanRegisterTime(role);

const Navbar: React.FC = () => {
  const { user, logout, isAuthenticated, canManageUsers } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [showQRScanner, setShowQRScanner] = useState(false);
  const isMobile = useIsMobile();
  const canOpenSettings = isAuthenticated && (user?.role === 'admin' || Boolean(user?.capabilities?.managePublicQr) || Boolean(user?.capabilities?.manageRates));
  const serverMode = isApiConfigured();
  const canOpenAutomation = serverMode && isAuthenticated && Boolean(user?.capabilities?.readAutomation);
  const canOpenPayroll = serverMode && isAuthenticated && Boolean(user?.capabilities?.exportPayroll);
  const canAccessInventory = (role?: string) =>
    serverMode
      ? Boolean(user?.capabilities?.manageInventory)
      : isDemoMode && demoCanAccessInventory(role);
  const canAccessInvoices = (role?: string) =>
    serverMode
      ? Boolean(user?.capabilities?.readInvoices) || demoCanAccessInvoices(role)
      : isDemoMode && demoCanAccessInvoices(role);
  const canOpenUsers = isAuthenticated && (isDemoMode ? canManageUsers() : Boolean(user?.capabilities?.manageUsers) || user?.role === 'admin');
  const canOpenAudit = isAuthenticated && user?.role === 'admin';
  const homeLabel = 'Dashboard';

  const isActive = (path: string) => {
    return location.pathname === path;
  };

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };
  
  const getInitials = (name: string) => {
    return name
      .split(' ')
      .map(part => part.charAt(0))
      .join('')
      .toUpperCase();
  };
  
  const [canOpenQR, setCanOpenQR] = useState(true);
  
  const handleOpenQRScanner = () => {
    if (!canOpenQR) return;
    
    setShowQRScanner(true);
    setCanOpenQR(false);
    
    setTimeout(() => {
      setCanOpenQR(true);
    }, 1500);
  };
  
  useEffect(() => {
    if (location.pathname === '/dashboard') {
      try {
        const storedMachines = localStorage.getItem('dashboard_machines');
        if (storedMachines) {
          const machines = JSON.parse(storedMachines);
          console.log(`Dashboard loaded with ${machines.length} machines`);
        }
      } catch (error) {
        console.error("Error checking machines on dashboard:", error);
      }
    }
  }, [location.pathname]);

  return (
    <>
      <header className="sticky top-0 z-40 w-full border-b bg-background/95 backdrop-blur">
        <div className="container flex h-16 items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
            {isAuthenticated && <Sheet>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="md:hidden">
                  <Menu className="h-5 w-5" />
                  <span className="sr-only">Åbn menu</span>
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="flex flex-col">
                <SheetHeader>
                  <SheetTitle>Maskine QR System</SheetTitle>
                </SheetHeader>
                <nav className="flex flex-col gap-2 mt-4">
                  <SheetClose asChild>
                    <Link 
                      to="/dashboard" 
                      className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                        isActive('/dashboard') 
                          ? 'bg-primary text-primary-foreground' 
                          : 'hover:bg-secondary'
                      }`}
                    >
                      <Home className="h-4 w-4" />
                      {homeLabel}
                    </Link>
                  </SheetClose>
                  <SheetClose asChild>
                    <Link
                      to="/kunder"
                      className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                        isActive('/kunder')
                          ? 'bg-primary text-primary-foreground'
                          : 'hover:bg-secondary'
                      }`}
                    >
                      <Users className="h-4 w-4" />
                      Kunder
                    </Link>
                  </SheetClose>
                  <SheetClose asChild>
                    <button
                      onClick={handleOpenQRScanner}
                      className="flex items-center gap-2 px-3 py-2 rounded-md text-sm hover:bg-secondary text-left"
                    >
                      <QrCode className="h-4 w-4" />
                      Scan QR-kode
                    </button>
                  </SheetClose>
                  {canOpenPayroll && (
                    <SheetClose asChild>
                      <Link
                        to="/lon"
                        className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                          isActive('/lon')
                            ? 'bg-primary text-primary-foreground'
                            : 'hover:bg-secondary'
                        }`}
                      >
                        <Wallet className="h-4 w-4" />
                        Løn
                      </Link>
                    </SheetClose>
                  )}
                  {canRegisterTime(user?.role) && (
                    <SheetClose asChild>
                      <Link 
                        to="/tidsregistrering" 
                        className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                          isActive('/tidsregistrering') 
                            ? 'bg-primary text-primary-foreground' 
                            : 'hover:bg-secondary'
                        }`}
                      >
                        <Clock className="h-4 w-4" />
                        Tidsregistrering
                      </Link>
                    </SheetClose>
                  )}
                  {canAccessInventory(user?.role) && (
                    <SheetClose asChild>
                      <Link 
                        to="/inventory" 
                        className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                          isActive('/inventory') 
                            ? 'bg-primary text-primary-foreground' 
                            : 'hover:bg-secondary'
                        }`}
                      >
                        <Package className="h-4 w-4" />
                        Lager
                      </Link>
                    </SheetClose>
                  )}
                  {canAccessInvoices(user?.role) && (
                    <>
                      <SheetClose asChild>
                        <Link 
                          to="/invoices" 
                          className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                            isActive('/invoices') 
                              ? 'bg-primary text-primary-foreground' 
                              : 'hover:bg-secondary'
                          }`}
                        >
                          <FileText className="h-4 w-4" />
                          Fakturaer
                        </Link>
                      </SheetClose>
                      <SheetClose asChild>
                        <Link 
                          to="/arkiv" 
                          className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                            isActive('/arkiv') 
                              ? 'bg-primary text-primary-foreground' 
                              : 'hover:bg-secondary'
                          }`}
                        >
                          <Archive className="h-4 w-4" />
                          Arkiv
                        </Link>
                      </SheetClose>
                    </>
                  )}
                  {isDemoMode && (user?.role === 'driver' || user?.role === 'admin' || user?.role === 'mechanic' || user?.role === 'technician') && (
                    <SheetClose asChild>
                      <Link 
                        to="/elearning" 
                        className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                          isActive('/elearning') 
                            ? 'bg-primary text-primary-foreground' 
                            : 'hover:bg-secondary'
                        }`}
                      >
                        <GraduationCap className="h-4 w-4" />
                        E-Learning
                      </Link>
                    </SheetClose>
                  )}
                  {canOpenAutomation && (
                    <SheetClose asChild>
                      <Link
                        to="/automation"
                        className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                          isActive('/automation') ? 'bg-primary text-primary-foreground' : 'hover:bg-secondary'
                        }`}
                      >
                        <Zap className="h-4 w-4" />
                        Automatisering
                      </Link>
                    </SheetClose>
                  )}
                    {canOpenSettings && (
                    <>
                      <SheetClose asChild>
                        <Link 
                          to="/settings" 
                          className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                            isActive('/settings') 
                              ? 'bg-primary text-primary-foreground' 
                              : 'hover:bg-secondary'
                          }`}
                        >
                          <Settings className="h-4 w-4" />
                          Indstillinger
                        </Link>
                      </SheetClose>
                      {canOpenUsers && <SheetClose asChild>
                        <Link 
                          to="/user-management" 
                          className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                            isActive('/user-management') 
                              ? 'bg-primary text-primary-foreground' 
                              : 'hover:bg-secondary'
                          }`}
                        >
                          <UserCog className="h-4 w-4" />
                          Brugere
                        </Link>
                      </SheetClose>}
                      {canOpenAudit && <SheetClose asChild>
                        <Link
                          to="/revisionslog"
                          className={`flex items-center gap-2 px-3 py-2 rounded-md text-sm ${
                            isActive('/revisionslog')
                              ? 'bg-primary text-primary-foreground'
                              : 'hover:bg-secondary'
                          }`}
                        >
                          <ScrollText className="h-4 w-4" />
                          Revisionslog
                        </Link>
                      </SheetClose>}
                    </>
                  )}
                </nav>
              </SheetContent>
            </Sheet>}
            
            <Link to="/" className="flex items-center space-x-2 min-w-0 shrink-0">
              <img src="/responsive-design_4351724.png" alt="Logo" className="h-8 w-8 object-contain shrink-0" />
              <span className="font-bold truncate hidden sm:inline">Maskine QR System</span>
            </Link>
          </div>
          
          <nav className="hidden md:flex items-center gap-5">
            {isAuthenticated && (
              <>
                <Link 
                  to="/dashboard" 
                  className={`text-sm font-medium transition-colors hover:text-primary ${
                    isActive('/dashboard') ? 'text-primary' : 'text-muted-foreground'
                  }`}
                >
                  {homeLabel}
                </Link>
                <Link
                  to="/kunder"
                  className={`text-sm font-medium transition-colors hover:text-primary ${
                    isActive('/kunder') ? 'text-primary' : 'text-muted-foreground'
                  }`}
                >
                  Kunder
                </Link>
                <Button 
                  variant="ghost" 
                  size="sm" 
                  onClick={handleOpenQRScanner}
                  className="flex items-center gap-1"
                >
                  <QrCode className="h-4 w-4 mr-1" />
                  Scan QR
                </Button>
                {canOpenPayroll && (
                  <Link
                    to="/lon"
                    className={`text-sm font-medium transition-colors hover:text-primary ${
                      isActive('/lon') ? 'text-primary' : 'text-muted-foreground'
                    }`}
                  >
                    <div className="flex items-center gap-1">
                      <Wallet className="h-4 w-4 mr-1" />
                      Løn
                    </div>
                  </Link>
                )}
                {canRegisterTime(user?.role) && (
                  <Link 
                    to="/tidsregistrering" 
                    className={`text-sm font-medium transition-colors hover:text-primary ${
                      isActive('/tidsregistrering') ? 'text-primary' : 'text-muted-foreground'
                    }`}
                  >
                    <div className="flex items-center gap-1">
                      <Clock className="h-4 w-4 mr-1" />
                      Tidsregistrering
                    </div>
                  </Link>
                )}
                {canAccessInventory(user?.role) && (
                  <Link 
                    to="/inventory" 
                    className={`text-sm font-medium transition-colors hover:text-primary ${
                      isActive('/inventory') ? 'text-primary' : 'text-muted-foreground'
                    }`}
                  >
                    <div className="flex items-center gap-1">
                      <Package className="h-4 w-4 mr-1" />
                      Lager
                    </div>
                  </Link>
                )}
                {canAccessInvoices(user?.role) && (
                  <>
                    <Link 
                      to="/invoices" 
                      className={`text-sm font-medium transition-colors hover:text-primary ${
                        isActive('/invoices') ? 'text-primary' : 'text-muted-foreground'
                      }`}
                    >
                      <div className="flex items-center gap-1">
                        <FileText className="h-4 w-4 mr-1" />
                        Fakturaer
                      </div>
                    </Link>
                    <Link 
                      to="/arkiv" 
                      className={`text-sm font-medium transition-colors hover:text-primary ${
                        isActive('/arkiv') ? 'text-primary' : 'text-muted-foreground'
                      }`}
                    >
                      <div className="flex items-center gap-1">
                        <Archive className="h-4 w-4 mr-1" />
                        Arkiv
                      </div>
                    </Link>
                  </>
                )}
                {canOpenAutomation && (
                  <Link
                    to="/automation"
                    className={`flex items-center gap-1 text-sm font-medium transition-colors hover:text-primary ${
                      isActive('/automation') ? 'text-primary' : 'text-muted-foreground'
                    }`}
                  >
                    <Zap className="h-4 w-4 mr-1" />
                    Automatisering
                  </Link>
                )}
                {canOpenSettings && (
                  <>
                    <Link 
                      to="/settings" 
                      className={`text-sm font-medium transition-colors hover:text-primary ${
                        isActive('/settings') ? 'text-primary' : 'text-muted-foreground'
                      }`}
                    >
                      <div className="flex items-center gap-1">
                        <Settings className="h-4 w-4 mr-1" />
                        Indstillinger
                      </div>
                    </Link>
                    {canOpenUsers && <Link 
                      to="/user-management" 
                      className={`text-sm font-medium transition-colors hover:text-primary ${
                        isActive('/user-management') ? 'text-primary' : 'text-muted-foreground'
                      }`}
                    >
                      <div className="flex items-center gap-1">
                        <UserCog className="h-4 w-4 mr-1" />
                        Brugere
                      </div>
                    </Link>}
                    {canOpenAudit && <Link
                      to="/revisionslog"
                      className={`text-sm font-medium transition-colors hover:text-primary ${
                        isActive('/revisionslog') ? 'text-primary' : 'text-muted-foreground'
                      }`}
                    >
                      <div className="flex items-center gap-1">
                        <ScrollText className="h-4 w-4 mr-1" />
                        Revisionslog
                      </div>
                    </Link>}
                  </>
                )}
              </>
            )}
          </nav>
          
          <div className="flex items-center gap-2 shrink-0">
            {serverMode && isAuthenticated && user && <NotificationBell key={user.id} />}
            {isAuthenticated ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" className="relative h-8 w-8 rounded-full">
                    <Avatar className="h-8 w-8">
                      <AvatarImage src={user?.profileImage || ""} alt={user?.name} />
                      <AvatarFallback>{user?.name ? getInitials(user.name) : 'U'}</AvatarFallback>
                    </Avatar>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-56" align="end" forceMount>
                  <DropdownMenuLabel className="font-normal">
                    <div className="flex flex-col space-y-1">
                      <p className="text-sm font-medium leading-none">{user?.name}</p>
                      <p className="text-xs leading-none text-muted-foreground">{user?.email}</p>
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {isDemoMode && (<><DropdownMenuItem onClick={() => navigate('/profile')}>
                    <User className="mr-2 h-4 w-4" />
                    <span>Profil</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator /></>)}
                  {serverMode && (
                    <DropdownMenuItem onClick={() => navigate('/skift-adgangskode')}>
                      <User className="mr-2 h-4 w-4" />
                      <span>Skift adgangskode</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={handleLogout}>
                    <LogOut className="mr-2 h-4 w-4" />
                    <span>Log ud</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button variant="default" size="sm" onClick={() => navigate('/')}>
                Log ind
              </Button>
            )}
          </div>
        </div>
      </header>
      
      {showQRScanner && (
        <QRScanner onClose={() => setShowQRScanner(false)} />
      )}
    </>
  );
};

export default Navbar;
