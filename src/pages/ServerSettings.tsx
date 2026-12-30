import PublicQrSettingsCard from '@/components/public-qr/PublicQrSettingsCard';
import TimeEntryNotificationSettings from '@/components/settings/TimeEntryNotificationSettings';
import { useAuth } from '@/hooks/useAuth';

const ServerSettings = () => {
  const { user, hasPermission } = useAuth();
  return (
    <main className="page-container space-y-6">
      <h1 className="text-3xl font-bold tracking-tight">Indstillinger</h1>
      <div className="max-w-3xl space-y-6">
        {user?.capabilities?.managePublicQr && <PublicQrSettingsCard />}
        {hasPermission('admin') && <TimeEntryNotificationSettings />}
      </div>
    </main>
  );
};

export default ServerSettings;
