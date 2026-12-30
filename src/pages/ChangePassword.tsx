import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/use-toast';
import { useAuth } from '@/hooks/useAuth';
import { apiRequest, ApiClientError } from '@/lib/apiClient';

const ChangePassword = () => {
  const { user, logout, mustChangePassword } = useAuth();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeatPassword, setRepeatPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 12) {
      toast({ variant: 'destructive', title: 'Adgangskoden skal være mindst 12 tegn' });
      return;
    }
    if (newPassword !== repeatPassword) {
      toast({ variant: 'destructive', title: 'De nye adgangskoder er ikke ens' });
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/auth/change-password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      toast({ title: 'Adgangskoden er ændret', description: 'Log ind igen med den nye adgangskode.' });
      await logout();
      navigate('/');
    } catch (error) {
      const message = error instanceof ApiClientError && error.status === 401
        ? 'Den nuværende adgangskode er forkert.'
        : 'Adgangskoden kunne ikke ændres.';
      toast({ variant: 'destructive', title: message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="page-container">
      <Card className="max-w-lg">
        <CardHeader>
          <CardTitle>Skift adgangskode</CardTitle>
          <CardDescription>
            {mustChangePassword
              ? 'Du skal vælge en ny adgangskode, før du kan bruge systemet.'
              : `Logget ind som ${user?.email}. Efter skiftet skal du logge ind igen.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="current-password">Nuværende adgangskode</Label>
              <Input id="current-password" type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-password">Ny adgangskode</Label>
              <Input id="new-password" type="password" autoComplete="new-password" required minLength={12} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="repeat-password">Gentag ny adgangskode</Label>
              <Input id="repeat-password" type="password" autoComplete="new-password" required minLength={12} value={repeatPassword} onChange={(e) => setRepeatPassword(e.target.value)} />
            </div>
            <Button type="submit" disabled={saving}>{saving ? 'Gemmer…' : 'Gem adgangskode'}</Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
};

export default ChangePassword;
