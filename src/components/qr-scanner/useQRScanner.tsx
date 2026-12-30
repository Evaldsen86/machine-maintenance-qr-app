import { useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useNavigate } from 'react-router-dom';
import { toast } from '@/components/ui/use-toast';
import { useMachines } from '@/hooks/useMachines';
import { isDemoMode } from '@/lib/appMode';
import { api, parsePublicQrToken, PUBLIC_QR_PREFIX, ServerMachine } from '@/lib/publicQr';

export const useQRScanner = (onClose: () => void, externalOnScan?: (data: string) => void) => {
  const navigate = useNavigate();
  const { isAuthenticated, user } = useAuth();
  const { machines } = useMachines();
  const [selectedTab, setSelectedTab] = useState('scan');
  
  const canSearchDemo = isDemoMode && isAuthenticated;
  const canSearchServer = !isDemoMode && Boolean(user?.capabilities?.readMachines);

  const open = (path: string) => {
    navigate(path);
    onClose();
  };

  const notFound = () =>
    toast({
      title: "Maskine ikke fundet",
      description: canSearchDemo || canSearchServer ? "Koden matcher ikke en kendt maskine" : "Brug det fulde link fra QR-koden",
      variant: "destructive",
    });

  const handleScan = async (data: string) => {
    if (externalOnScan) {
      externalOnScan(data);
      return;
    }

    try {
      // Clean the scanned data
      const cleanData = data.trim();
      const cleanDataLower = cleanData.toLowerCase();

      const token = parsePublicQrToken(cleanData);
      if (token) return open(`${PUBLIC_QR_PREFIX}${token}`);

      if (canSearchServer) {
        const list = await api<ServerMachine[]>('/machines');
        const hit = list.find((m) => [m.name, m.serialNumber].some((v) => v.toLowerCase() === cleanDataLower));
        return hit ? open(`/machine/${hit.id}`) : notFound();
      }

      // Lookup by name or id is limited to signed-in demo users.
      if (!canSearchDemo) return notFound();
      
      // Try to find machine by ID (case-insensitive) or QR code
      const machine = machines.find(m => {
        const machineIdLower = m.id.toLowerCase();
        const machineQrCodeLower = m.qrCode?.toLowerCase() || '';
        
        return (
          m.id === cleanData ||
          machineIdLower === cleanDataLower ||
          machineIdLower === `machine-${cleanDataLower}` ||
          machineIdLower === cleanDataLower.replace('machine-', '') ||
          machineQrCodeLower === cleanDataLower ||
          m.qrCode === cleanData
        );
      });

      if (machine) {
        open(`/machine/${machine.id}`);
        return;
      }

      notFound();
    } catch (error) {
      toast({
        title: "Ugyldig QR-kode",
        description: "QR-koden kunne ikke læses korrekt",
        variant: "destructive",
      });
    }
  };

  return {
    selectedTab,
    setSelectedTab,
    handleScan,
    machines: canSearchDemo ? machines : [],
    canSearchDemo,
    canSearchServer,
  };
};
