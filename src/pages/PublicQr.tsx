import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { QrCode } from 'lucide-react';
import PublicMachineView from '@/components/public-qr/PublicMachineView';
import { useAuth } from '@/hooks/useAuth';
import { ApiClientError } from '@/lib/apiClient';
import { api, fetchPublicMachine, isPublicToken, PublicMachine, publicImageUrl } from '@/lib/publicQr';

type State = { status: 'loading' } | { status: 'ready'; machine: PublicMachine } | { status: 'error'; message: string };

const NOT_FOUND = 'QR-koden er ugyldig eller ikke længere aktiv.';

const PublicQr = () => {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { user, isLoading } = useAuth();
  const [state, setState] = useState<State>({ status: 'loading' });
  // The flag can only reduce access, so staff can check what visitors see.
  const forcePublic = new URLSearchParams(window.location.search).get('visning') === 'offentlig';
  const canOpenInternal = !forcePublic && Boolean(user?.capabilities?.readMachines);

  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  useEffect(() => {
    if (isLoading) return;
    let cancelled = false;
    setState({ status: 'loading' });
    if (!isPublicToken(token)) {
      setState({ status: 'error', message: NOT_FOUND });
      return;
    }
    (async () => {
      // Staff of the owning company continue to the internal page; the backend decides.
      if (canOpenInternal) {
        try {
          const { machineId } = await api<{ machineId: string }>('/qr-codes/validate', 'POST', { qrToken: token });
          if (!cancelled) navigate(`/machine/${machineId}`, { replace: true });
          return;
        } catch {
          // Fall through to the public view.
        }
      }
      try {
        const machine = await fetchPublicMachine(token);
        if (!cancelled) setState({ status: 'ready', machine });
      } catch (error) {
        if (cancelled) return;
        const status = error instanceof ApiClientError ? error.status : -1;
        const message =
          status === 404 ? NOT_FOUND
          : status === 429 ? 'For mange forespørgsler. Prøv igen om et øjeblik.'
          : 'Oplysningerne kunne ikke hentes. Prøv igen senere.';
        setState({ status: 'error', message });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, isLoading, canOpenInternal, navigate]);

  return (
    <div className="min-h-screen bg-gradient-to-b from-background to-secondary/50" data-testid="public-qr-page">
      <header className="border-b bg-background/95">
        <div className="mx-auto flex h-14 max-w-xl items-center gap-2 px-4">
          <img src="/responsive-design_4351724.png" alt="" className="h-7 w-7 object-contain" />
          <span className="font-bold">Maskiina</span>
        </div>
      </header>
      <main className="mx-auto max-w-xl px-4 py-6">
        {state.status === 'loading' && <p className="py-16 text-center text-muted-foreground animate-pulse">Henter oplysninger…</p>}
        {state.status === 'error' && (
          <div className="py-16 text-center space-y-3" role="alert">
            <div className="inline-flex rounded-full bg-primary/10 p-3"><QrCode className="h-8 w-8 text-primary" /></div>
            <h1 className="text-xl font-semibold">Oplysninger ikke tilgængelige</h1>
            <p className="text-muted-foreground">{state.message}</p>
          </div>
        )}
        {state.status === 'ready' && <PublicMachineView machine={state.machine} imageUrl={(id) => publicImageUrl(token!, id)} />}
      </main>
    </div>
  );
};

export default PublicQr;
