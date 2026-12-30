import { isApiConfigured } from '@/lib/apiClient';
import { toast } from '@/components/ui/use-toast';

export function refuseUnsavedApiTaskWrite() {
  if (!isApiConfigured()) return false;
  toast({
    variant: 'destructive',
    title: 'Ændringen blev ikke gemt',
    description: 'Opgaver gemmes ikke på serveren endnu.',
  });
  return true;
}
