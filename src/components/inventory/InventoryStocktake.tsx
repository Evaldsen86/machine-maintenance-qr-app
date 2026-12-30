import React, { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { InventoryPart } from '@/types';
import { sortPartsForWarehouse } from '@/utils/inventoryCalculations';
import { parseDanishNumber } from '@/utils/danishNumber';
import { ClipboardList } from 'lucide-react';
import { toast } from '@/components/ui/use-toast';

interface InventoryStocktakeProps {
  parts: InventoryPart[];
  onApplyCount: (id: string, newQuantity: number) => void | Promise<void>;
}

const InventoryStocktake: React.FC<InventoryStocktakeProps> = ({ parts, onApplyCount }) => {
  const sorted = useMemo(() => sortPartsForWarehouse(parts), [parts]);
  const [draft, setDraft] = useState<Record<string, string>>({});

  const setCount = (id: string, value: string) => {
    setDraft(prev => ({ ...prev, [id]: value }));
  };

  const parseCount = (raw: string): number | null => {
    const n = parseDanishNumber(raw);
    if (n == null || n < 0) return null;
    const scaled = n * 1000;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) return null;
    return Math.round(scaled) / 1000;
  };

  const applyAll = async () => {
    const pending: { id: string; name: string; quantity: number; raw: string }[] = [];
    for (const p of sorted) {
      const raw = draft[p.id];
      if (raw === undefined || raw.trim() === '') continue;
      const n = parseCount(raw);
      if (n === null) {
        toast({
          variant: 'destructive',
          title: 'Ugyldigt tal',
          description: `Ret optælling for ${p.name}. Brug et tal med højst tre decimaler, fx 12,5.`,
        });
        return;
      }
      pending.push({ id: p.id, name: p.name, quantity: n, raw });
    }

    let applied = 0;
    const remaining: Record<string, string> = { ...draft };
    for (const row of pending) {
      const part = sorted.find((p) => p.id === row.id);
      if (!part) continue;
      if (row.quantity === part.quantity) {
        delete remaining[row.id];
        continue;
      }
      try {
        await onApplyCount(row.id, row.quantity);
        delete remaining[row.id];
        applied++;
      } catch (error) {
        const detail = error instanceof Error ? error.message : `Kunne ikke gemme optælling for ${row.name}.`;
        toast({
          variant: 'destructive',
          title: applied > 0 ? 'Optælling blev kun delvist gemt' : 'Optælling blev ikke gemt',
          description: applied > 0
            ? `${applied} linje${applied !== 1 ? 'r' : ''} blev gemt. ${row.name} blev ikke gemt: ${detail}`
            : detail,
        });
        setDraft(remaining);
        return;
      }
    }
    if (applied === 0) {
      toast({ title: 'Ingen ændringer', description: 'Udfyld optalt antal der hvor det afviger fra systemet.' });
      setDraft(remaining);
      return;
    }
    toast({ title: 'Optælling gemt', description: `${applied} linje${applied !== 1 ? 'r' : ''} er opdateret.` });
    setDraft(remaining);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ClipboardList className="h-5 w-5" />
          Optælling
        </CardTitle>
        <CardDescription>
          Listen er sorteret efter kategori og placering. Indtast optalt antal hvor det afviger fra forventet, og gem.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-lg border overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-3 font-medium">Kategori</th>
                <th className="text-left p-3 font-medium">Placering</th>
                <th className="text-left p-3 font-medium">Navn</th>
                <th className="text-left p-3 font-medium">Art.nr.</th>
                <th className="text-right p-3 font-medium">Forventet</th>
                <th className="text-right p-3 font-medium w-28">Optalt</th>
                <th className="text-right p-3 font-medium">Diff.</th>
              </tr>
            </thead>
            <tbody>
              {sorted.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-muted-foreground">
                    Ingen reservedele at tælle.
                  </td>
                </tr>
              ) : (
                sorted.map(part => {
                  const raw = draft[part.id] ?? '';
                  const parsed = parseCount(raw);
                  const diff =
                    parsed !== null && parsed !== part.quantity ? parsed - part.quantity : null;
                  return (
                    <tr key={part.id} className="border-t hover:bg-muted/30">
                      <td className="p-3 text-muted-foreground">{part.category || '—'}</td>
                      <td className="p-3 font-mono text-xs">{part.location || '—'}</td>
                      <td className="p-3 font-medium">{part.name}</td>
                      <td className="p-3 text-muted-foreground">{part.partNumber}</td>
                      <td className="p-3 text-right">{part.quantity}</td>
                      <td className="p-3 text-right">
                        <Input
                          className="h-8 text-right"
                          inputMode="decimal"
                          placeholder="—"
                          value={raw}
                          onChange={e => setCount(part.id, e.target.value)}
                        />
                      </td>
                      <td className="p-3 text-right">
                        {diff === null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span className={diff === 0 ? 'text-muted-foreground' : diff > 0 ? 'text-green-700' : 'text-amber-800'}>
                            {diff > 0 ? '+' : ''}{diff}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end">
          <Button type="button" onClick={applyAll} disabled={sorted.length === 0}>
            Anvend optælling
          </Button>
        </div>
      </CardContent>
    </Card>
  );
};

export default InventoryStocktake;
