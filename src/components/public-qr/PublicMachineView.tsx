import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { KeyValues, label, PublicMachine } from '@/lib/publicQr';

type Row = [string, string | number | undefined];

const rowsOf = (values?: KeyValues): Row[] => Object.entries(values || {}).map(([k, v]) => [label(k), v]);

const SpecList: React.FC<{ rows: Row[] }> = ({ rows }) => (
  <dl className="divide-y">
    {rows
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4 py-2.5 text-sm">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="font-medium text-right break-words min-w-0">{v}</dd>
        </div>
      ))}
  </dl>
);

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <Card>
    <CardHeader className="p-4 pb-1">
      <CardTitle className="text-base">{title}</CardTitle>
    </CardHeader>
    <CardContent className="p-4 pt-1">{children}</CardContent>
  </Card>
);

const PublicMachineView: React.FC<{ machine: PublicMachine; imageUrl: (id: string) => string | undefined }> = ({ machine, imageUrl }) => {
  const general: Row[] = (['category', 'manufacturer', 'model', 'year', 'serialNumber'] as const)
    .filter((k) => machine[k] !== undefined)
    .map((k) => [label(k), machine[k]]);
  const images = (machine.images || []).filter((i) => imageUrl(i.id));
  const empty = Object.keys(machine).length === 0;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight break-words">{machine.name || 'Tekniske oplysninger'}</h1>
        <p className="text-sm text-muted-foreground mt-1">Offentlige tekniske oplysninger</p>
      </div>
      {empty && <p className="text-sm text-muted-foreground">Der er endnu ingen oplysninger at vise.</p>}
      {images.map((img) => (
        <figure key={img.id} className="overflow-hidden rounded-lg border bg-card">
          <img src={imageUrl(img.id)} alt={img.caption || machine.name || 'Billede af udstyret'} className="w-full max-h-80 object-cover" referrerPolicy="no-referrer" />
          {img.caption && <figcaption className="px-4 py-2 text-sm text-muted-foreground">{img.caption}</figcaption>}
        </figure>
      ))}
      {general.length > 0 && <Section title="Generelt"><SpecList rows={general} /></Section>}
      {machine.identificationNumbers && <Section title={label('identificationNumbers')}><SpecList rows={rowsOf(machine.identificationNumbers)} /></Section>}
      {machine.specifications && <Section title={label('specifications')}><SpecList rows={rowsOf(machine.specifications)} /></Section>}
      {machine.equipment?.map((e, i) => (
        <Section key={i} title={e.label ? `${label(e.type)}: ${e.label}` : label(e.type)}>
          <SpecList
            rows={[
              [label('manufacturer'), e.manufacturer],
              [label('model'), e.model],
              [label('year'), e.year],
              [label('serialNumber'), e.serialNumber],
              ...rowsOf(e.specifications),
            ]}
          />
        </Section>
      ))}
    </div>
  );
};

export default PublicMachineView;
