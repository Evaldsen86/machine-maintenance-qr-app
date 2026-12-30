import { FormEvent, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/use-toast';
import { api } from '@/lib/publicQr';
import { ApiClientError } from '@/lib/apiClient';
import { listCustomers, listWorkOrders, CustomerRecord, WorkOrderRecord } from '@/lib/workshopStore';

type CompanyUser = { id: string; fullName: string };

type RateRow = {
  id: string;
  kind: 'cost' | 'sale';
  userId?: string | null;
  userName?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  workOrderId?: string | null;
  workOrderNumber?: string | null;
  workOrderTitle?: string | null;
  hourlyRate: number;
  currency: string;
  validFrom: string;
  validTo?: string | null;
};

const today = () => new Date().toISOString().slice(0, 10);

const toIsoDate = (value: string) => `${value}T00:00:00.000Z`;

const formatDay = (value?: string | null) => (value ? value.slice(0, 10) : 'åben');

const RatesSettingsCard = () => {
  const [rates, setRates] = useState<RateRow[]>([]);
  const [users, setUsers] = useState<CompanyUser[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [workOrders, setWorkOrders] = useState<WorkOrderRecord[]>([]);
  const [error, setError] = useState(false);
  const [costForm, setCostForm] = useState({ userId: '', hourlyRate: '', validFrom: today() });
  const [saleForm, setSaleForm] = useState({
    target: 'customer' as 'customer' | 'workOrder',
    customerId: '',
    workOrderId: '',
    hourlyRate: '',
    validFrom: today(),
  });

  const load = async () => {
    try {
      const [nextRates, nextUsers, nextCustomers, nextWorkOrders] = await Promise.all([
        api<RateRow[]>('/rates'),
        api<CompanyUser[]>('/users'),
        listCustomers(),
        listWorkOrders(),
      ]);
      setRates(nextRates);
      setUsers(nextUsers);
      setCustomers(nextCustomers);
      setWorkOrders(nextWorkOrders);
      setError(false);
    } catch {
      setError(true);
    }
  };

  useEffect(() => {
    load().catch(() => undefined);
  }, []);

  const saveCost = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('/rates', 'POST', {
        kind: 'cost',
        userId: costForm.userId,
        hourlyRate: Number(costForm.hourlyRate),
        validFrom: toIsoDate(costForm.validFrom),
      });
      setCostForm({ userId: '', hourlyRate: '', validFrom: today() });
      await load();
      toast({ title: 'Kostpris gemt' });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Kostprisen blev ikke gemt',
        description: err instanceof ApiClientError ? err.message : undefined,
      });
    }
  };

  const saveSale = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('/rates', 'POST', {
        kind: 'sale',
        customerId: saleForm.target === 'customer' ? saleForm.customerId : undefined,
        workOrderId: saleForm.target === 'workOrder' ? saleForm.workOrderId : undefined,
        hourlyRate: Number(saleForm.hourlyRate),
        validFrom: toIsoDate(saleForm.validFrom),
      });
      setSaleForm({
        target: saleForm.target,
        customerId: '',
        workOrderId: '',
        hourlyRate: '',
        validFrom: today(),
      });
      await load();
      toast({ title: 'Salgspris gemt' });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Salgsprisen blev ikke gemt',
        description: err instanceof ApiClientError ? err.message : undefined,
      });
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Satser</CardTitle>
        <CardDescription>
          Kostpriser pr. medarbejder og salgspriser pr. kunde eller arbejdsordre. En ny sats gælder fra den valgte dato.
          Allerede godkendte tider beholder den sats, der blev gemt ved godkendelsen.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error && <p className="text-sm text-destructive">Satserne kunne ikke hentes.</p>}

        <form onSubmit={saveCost} className="grid gap-3 md:grid-cols-4">
          <div>
            <Label>Medarbejder</Label>
            <Select value={costForm.userId} onValueChange={(value) => setCostForm({ ...costForm, userId: value })}>
              <SelectTrigger aria-label="Medarbejder">
                <SelectValue placeholder="Vælg medarbejder" />
              </SelectTrigger>
              <SelectContent>
                {users.map((user) => (
                  <SelectItem key={user.id} value={user.id}>
                    {user.fullName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="cost-rate">Kostpris pr. time</Label>
            <Input
              id="cost-rate"
              type="number"
              min="0"
              step="0.01"
              value={costForm.hourlyRate}
              onChange={(e) => setCostForm({ ...costForm, hourlyRate: e.target.value })}
              required
            />
          </div>
          <div>
            <Label htmlFor="cost-from">Gælder fra</Label>
            <Input
              id="cost-from"
              type="date"
              value={costForm.validFrom}
              onChange={(e) => setCostForm({ ...costForm, validFrom: e.target.value })}
              required
            />
          </div>
          <div className="flex items-end">
            <Button type="submit">Gem kostpris</Button>
          </div>
        </form>

        <form onSubmit={saveSale} className="grid gap-3 md:grid-cols-4">
          <div>
            <Label>Salgspris for</Label>
            <Select
              value={saleForm.target}
              onValueChange={(value: 'customer' | 'workOrder') => setSaleForm({ ...saleForm, target: value })}
            >
              <SelectTrigger aria-label="Salgspris for">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="customer">Kunde</SelectItem>
                <SelectItem value="workOrder">Arbejdsordre</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {saleForm.target === 'customer' ? (
            <div>
              <Label>Kunde</Label>
              <Select value={saleForm.customerId} onValueChange={(value) => setSaleForm({ ...saleForm, customerId: value })}>
                <SelectTrigger aria-label="Kunde">
                  <SelectValue placeholder="Vælg kunde" />
                </SelectTrigger>
                <SelectContent>
                  {customers.map((customer) => (
                    <SelectItem key={customer.id} value={customer.id}>
                      {customer.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <div>
              <Label>Arbejdsordre</Label>
              <Select
                value={saleForm.workOrderId}
                onValueChange={(value) => setSaleForm({ ...saleForm, workOrderId: value })}
              >
                <SelectTrigger aria-label="Arbejdsordre">
                  <SelectValue placeholder="Vælg arbejdsordre" />
                </SelectTrigger>
                <SelectContent>
                  {workOrders.map((workOrder) => (
                    <SelectItem key={workOrder.id} value={workOrder.id}>
                      {workOrder.number} · {workOrder.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div>
            <Label htmlFor="sale-rate">Salgspris pr. time</Label>
            <Input
              id="sale-rate"
              type="number"
              min="0"
              step="0.01"
              value={saleForm.hourlyRate}
              onChange={(e) => setSaleForm({ ...saleForm, hourlyRate: e.target.value })}
              required
            />
          </div>
          <div>
            <Label htmlFor="sale-from">Gælder fra</Label>
            <Input
              id="sale-from"
              type="date"
              value={saleForm.validFrom}
              onChange={(e) => setSaleForm({ ...saleForm, validFrom: e.target.value })}
              required
            />
          </div>
          <div className="flex items-end">
            <Button type="submit">Gem salgspris</Button>
          </div>
        </form>

        <div className="space-y-2">
          {rates.map((rate) => (
            <div key={rate.id} className="rounded-md border p-3 text-sm">
              <div className="font-medium">
                {rate.kind === 'cost' ? 'Kostpris' : 'Salgspris'} · {rate.hourlyRate} {rate.currency}/time
              </div>
              <div className="text-muted-foreground">
                {rate.kind === 'cost'
                  ? rate.userName
                  : rate.workOrderId
                    ? `${rate.workOrderNumber || ''} ${rate.workOrderTitle || ''}`.trim()
                    : rate.customerName}
                {' · '}
                {formatDay(rate.validFrom)} – {formatDay(rate.validTo)}
              </div>
            </div>
          ))}
          {rates.length === 0 && !error && <p className="text-sm text-muted-foreground">Ingen satser endnu.</p>}
        </div>
      </CardContent>
    </Card>
  );
};

export default RatesSettingsCard;
