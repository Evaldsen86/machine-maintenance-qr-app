import { FormEvent, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/use-toast';
import { apiRequest, ApiClientError } from '@/lib/apiClient';

interface RoleInfo { code: string; name: string }
interface CompanyUser {
  id: string;
  email: string;
  fullName: string;
  status: string;
  isCompanyAdmin: boolean;
  mustChangePassword?: boolean;
  roles: RoleInfo[];
}

const ROLE_LABELS: Record<string, string> = {
  admin: 'Administrator',
  leader: 'Leder',
  finance: 'Økonomi',
  technician: 'Tekniker',
  mechanic: 'Mekaniker',
  blacksmith: 'Smed',
  lagermand: 'Lagermand',
  driver: 'Chauffør',
};

const ServerUsers = () => {
  const [users, setUsers] = useState<CompanyUser[]>([]);
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [error, setError] = useState(false);
  const [form, setForm] = useState({ fullName: '', email: '', password: '', roleCode: 'technician' });
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [temporaryPassword, setTemporaryPassword] = useState('');

  const load = async () => {
    try {
      const [userRes, roleRes] = await Promise.all([
        apiRequest<{ data: CompanyUser[] }>('/users'),
        apiRequest<{ data: RoleInfo[] }>('/roles'),
      ]);
      setUsers(userRes.data);
      setRoles(roleRes.data);
      setError(false);
    } catch {
      setError(true);
    }
  };

  useEffect(() => { load(); }, []);

  const createUser = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/users', {
        method: 'POST',
        body: { fullName: form.fullName, email: form.email, password: form.password, roleCodes: form.roleCode ? [form.roleCode] : [] },
      });
      toast({ title: 'Bruger oprettet', description: 'Brugeren skal skifte adgangskoden ved første login.' });
      setForm({ fullName: '', email: '', password: '', roleCode: 'technician' });
      await load();
    } catch (err) {
      toast({ variant: 'destructive', title: err instanceof ApiClientError && err.status === 409 ? 'E-mailen findes allerede' : 'Brugeren kunne ikke oprettes' });
    }
  };

  const setRole = async (user: CompanyUser, roleCode: string, assign: boolean) => {
    try {
      if (assign) await apiRequest(`/users/${user.id}/roles`, { method: 'POST', body: { roleCode } });
      else await apiRequest(`/users/${user.id}/roles/${roleCode}`, { method: 'DELETE' });
      toast({ title: assign ? 'Rolle tildelt' : 'Rolle fjernet', description: 'Brugeren skal logge ind igen.' });
      await load();
    } catch (err) {
      toast({ variant: 'destructive', title: err instanceof ApiClientError && err.status === 409 ? 'Den sidste administrator kan ikke fjernes' : 'Rollen kunne ikke ændres' });
    }
  };

  const setStatus = async (user: CompanyUser, status: 'active' | 'disabled') => {
    try {
      await apiRequest(`/users/${user.id}`, { method: 'PATCH', body: { status } });
      toast({ title: status === 'disabled' ? 'Bruger deaktiveret' : 'Bruger aktiveret' });
      await load();
    } catch (err) {
      toast({ variant: 'destructive', title: err instanceof ApiClientError && err.status === 409 ? 'Den sidste administrator kan ikke deaktiveres' : 'Status kunne ikke ændres' });
    }
  };

  const resetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetFor) return;
    try {
      await apiRequest(`/users/${resetFor}/reset-password`, { method: 'POST', body: { temporaryPassword } });
      toast({ title: 'Midlertidig adgangskode gemt', description: 'Brugeren skal vælge en ny adgangskode ved næste login.' });
      setResetFor(null);
      setTemporaryPassword('');
    } catch {
      toast({ variant: 'destructive', title: 'Adgangskoden kunne ikke nulstilles' });
    }
  };

  return (
    <main className="page-container space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Brugere</h1>
        <p className="text-muted-foreground">Opret brugere, tildel roller og nulstil adgangskoder.</p>
      </div>

      <Card>
        <CardHeader><CardTitle>Ny bruger</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={createUser} className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="user-name">Navn</Label><Input id="user-name" required minLength={2} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></div>
            <div className="space-y-1.5"><Label htmlFor="user-email">E-mail</Label><Input id="user-email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
            <div className="space-y-1.5"><Label htmlFor="user-password">Midlertidig adgangskode</Label><Input id="user-password" type="password" required minLength={12} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
            <div className="space-y-1.5">
              <Label htmlFor="user-role">Rolle</Label>
              <select id="user-role" className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={form.roleCode} onChange={(e) => setForm({ ...form, roleCode: e.target.value })}>
                <option value="">Ingen rolle</option>
                {roles.map((role) => <option key={role.code} value={role.code}>{ROLE_LABELS[role.code] || role.name}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2"><Button type="submit">Opret bruger</Button></div>
          </form>
        </CardContent>
      </Card>

      {error && <p className="text-destructive">Brugerne kunne ikke hentes.</p>}
      <div className="space-y-4">
        {users.map((user) => (
          <Card key={user.id} data-testid={`user-${user.email}`}>
            <CardHeader className="pb-2">
              <CardTitle className="text-lg">{user.fullName}</CardTitle>
              <p className="text-sm text-muted-foreground">{user.email} · {user.status === 'active' ? 'Aktiv' : 'Deaktiveret'}{user.mustChangePassword ? ' · skal skifte adgangskode' : ''}</p>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-2">
                {roles.map((role) => {
                  const assigned = user.roles.some((r) => r.code === role.code);
                  return (
                    <Button key={role.code} type="button" size="sm" variant={assigned ? 'default' : 'outline'} onClick={() => setRole(user, role.code, !assigned)}>
                      {ROLE_LABELS[role.code] || role.name}
                    </Button>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-2">
                {user.status === 'active'
                  ? <Button type="button" variant="outline" onClick={() => setStatus(user, 'disabled')}>Deaktivér</Button>
                  : <Button type="button" variant="outline" onClick={() => setStatus(user, 'active')}>Aktivér</Button>}
                <Button type="button" variant="outline" onClick={() => { setResetFor(user.id); setTemporaryPassword(''); }}>Nulstil adgangskode</Button>
              </div>
              {resetFor === user.id && (
                <form onSubmit={resetPassword} className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1.5">
                    <Label htmlFor={`reset-${user.id}`}>Ny midlertidig adgangskode</Label>
                    <Input id={`reset-${user.id}`} type="password" required minLength={12} value={temporaryPassword} onChange={(e) => setTemporaryPassword(e.target.value)} />
                  </div>
                  <Button type="submit">Gem</Button>
                  <Button type="button" variant="ghost" onClick={() => setResetFor(null)}>Annuller</Button>
                </form>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </main>
  );
};

export default ServerUsers;
