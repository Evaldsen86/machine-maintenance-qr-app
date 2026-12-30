import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Receipt } from 'lucide-react';
import { api } from '@/lib/publicQr';
import { formatCurrency } from '@/utils/currencyUtils';
import { isApiConfigured } from '@/lib/apiClient';

type Overview = {
  count: number;
  totalAmount: number;
};

const UninvoicedWorkWidget: React.FC<{ canReadBilling: boolean }> = ({ canReadBilling }) => {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!canReadBilling || !isApiConfigured()) {
      setOverview(null);
      return;
    }
    let cancelled = false;
    api<Overview>('/billing/uninvoiced-overview')
      .then((data) => {
        if (!cancelled) {
          setOverview({ count: data.count, totalAmount: data.totalAmount });
          setError(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOverview(null);
          setError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [canReadBilling]);

  if (!canReadBilling || !isApiConfigured()) return null;

  return (
    <Card className="glass" data-testid="uninvoiced-work-widget">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">Ufaktureret arbejde</CardTitle>
        <Receipt className="h-4 w-4 text-muted-foreground" />
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-sm text-muted-foreground">Oversigten kunne ikke hentes.</p>
        ) : (
          <>
            <div className="text-2xl font-bold">{overview ? formatCurrency(overview.totalAmount) : '…'}</div>
            <p className="text-xs text-muted-foreground">
              {overview ? `${overview.count} åbne kilder klar til fakturering` : 'Henter åbne kilder…'}
            </p>
            <Link to="/invoices" className="text-xs text-primary underline-offset-2 hover:underline">
              Åbn fakturaer
            </Link>
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default UninvoicedWorkWidget;
