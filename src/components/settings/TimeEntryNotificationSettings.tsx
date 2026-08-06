import React, { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/hooks/use-toast";
import { apiRequest, isApiConfigured, ApiClientError } from "@/lib/apiClient";
import { AtSign, Clock, Loader2, Trash2 } from "lucide-react";

type RecipientConfig = {
  userIds: string[];
  roleCodes: string[];
  externalEmails: string[];
};

type NotificationSetting = {
  notificationType: string;
  enabled: boolean;
  recipientConfig: RecipientConfig;
};

type CompanyUser = { id: string; fullName: string; email: string };
type CompanyRole = { id: string; code: string; name: string };

const ROLE_LABELS: Record<string, string> = {
  admin: "Administrator",
  leader: "Leder",
  technician: "Tekniker",
  mechanic: "Mekaniker",
  lagermand: "Lagermand",
};

const emptyConfig = (): RecipientConfig => ({
  userIds: [],
  roleCodes: [],
  externalEmails: [],
});

/**
 * Pilot card: company email settings for time_entry_submitted.
 * Speaks only in user language — no SMTP/provider terms.
 */
const TimeEntryNotificationSettings: React.FC = () => {
  const apiReady = isApiConfigured();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [config, setConfig] = useState<RecipientConfig>(emptyConfig());
  const [users, setUsers] = useState<CompanyUser[]>([]);
  const [roles, setRoles] = useState<CompanyRole[]>([]);
  const [externalInput, setExternalInput] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!apiReady) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [settingRes, usersRes, rolesRes] = await Promise.all([
        apiRequest<{ success: boolean; data: NotificationSetting }>(
          "/notification-settings/time_entry_submitted"
        ),
        apiRequest<{ success: boolean; data: CompanyUser[] }>("/users"),
        apiRequest<{ success: boolean; data: CompanyRole[] }>("/roles"),
      ]);

      setEnabled(Boolean(settingRes.data.enabled));
      setConfig({
        userIds: settingRes.data.recipientConfig?.userIds || [],
        roleCodes: settingRes.data.recipientConfig?.roleCodes || [],
        externalEmails: settingRes.data.recipientConfig?.externalEmails || [],
      });
      setUsers(usersRes.data || []);
      setRoles(rolesRes.data || []);
    } catch (err) {
      const message =
        err instanceof ApiClientError
          ? err.message
          : "Kunne ikke hente notifikationsindstillinger.";
      setLoadError(message);
    } finally {
      setLoading(false);
    }
  }, [apiReady]);

  useEffect(() => {
    load();
  }, [load]);

  const toggleUser = (userId: string) => {
    setConfig((prev) => ({
      ...prev,
      userIds: prev.userIds.includes(userId)
        ? prev.userIds.filter((id) => id !== userId)
        : [...prev.userIds, userId],
    }));
  };

  const toggleRole = (code: string) => {
    setConfig((prev) => ({
      ...prev,
      roleCodes: prev.roleCodes.includes(code)
        ? prev.roleCodes.filter((c) => c !== code)
        : [...prev.roleCodes, code],
    }));
  };

  const addExternal = () => {
    const email = externalInput.trim().toLowerCase();
    if (!email.includes("@")) {
      toast({
        variant: "destructive",
        title: "Ugyldig e-mail",
        description: "Indtast en gyldig e-mailadresse.",
      });
      return;
    }
    if (config.externalEmails.includes(email)) {
      setExternalInput("");
      return;
    }
    setConfig((prev) => ({
      ...prev,
      externalEmails: [...prev.externalEmails, email],
    }));
    setExternalInput("");
  };

  const removeExternal = (email: string) => {
    setConfig((prev) => ({
      ...prev,
      externalEmails: prev.externalEmails.filter((e) => e !== email),
    }));
  };

  const save = async () => {
    setSaving(true);
    try {
      await apiRequest("/notification-settings/time_entry_submitted", {
        method: "PUT",
        body: {
          enabled,
          recipientConfig: config,
        },
      });
      toast({
        title: "Gemt",
        description: "Indstillinger for tidsgodkendelse er opdateret.",
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Kunne ikke gemme",
        description:
          err instanceof ApiClientError
            ? err.message
            : "Der opstod en fejl. Prøv igen.",
      });
    } finally {
      setSaving(false);
    }
  };

  if (!apiReady) {
    return (
      <div className="rounded-lg border p-4 bg-muted/30">
        <h3 className="font-medium flex items-center gap-2">
          <Clock className="w-4 h-4" />
          Tidsregistrering til godkendelse
        </h3>
        <p className="text-sm text-muted-foreground mt-2">
          E-mailindstillinger kræver forbindelse til Maskiina-serveren
          (VITE_API_URL). Kontakt systemadministratoren, hvis dette skal
          aktiveres.
        </p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
        <Loader2 className="w-4 h-4 animate-spin" />
        Henter indstillinger…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="rounded-lg border border-destructive/40 p-4">
        <h3 className="font-medium">Tidsregistrering til godkendelse</h3>
        <p className="text-sm text-muted-foreground mt-2">{loadError}</p>
        <p className="text-sm text-muted-foreground mt-1">
          Log ind med en virksomhedsadministrator for at ændre indstillingerne.
        </p>
        <Button variant="outline" size="sm" className="mt-3" onClick={load}>
          Prøv igen
        </Button>
      </div>
    );
  }

  return (
    <div className="rounded-lg border p-4 space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="font-medium flex items-center gap-2">
            <Clock className="w-4 h-4" />
            Tidsregistrering til godkendelse
          </h3>
          <p className="text-sm text-muted-foreground mt-1">
            Send e-mail, når en medarbejder indsender timer til godkendelse.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className={enabled ? "text-green-600 text-sm font-medium" : "text-muted-foreground text-sm"}>
            {enabled ? "Aktiveret" : "Deaktiveret"}
          </span>
          <Switch checked={enabled} onCheckedChange={setEnabled} />
        </div>
      </div>

      <Separator />

      <div className={enabled ? "space-y-4" : "space-y-4 opacity-60 pointer-events-none"}>
        <div>
          <h4 className="text-sm font-medium mb-2">Modtagere — brugere</h4>
          <p className="text-xs text-muted-foreground mb-2">
            Vælg konkrete personer i virksomheden.
          </p>
          <div className="flex flex-wrap gap-2">
            {users.length === 0 && (
              <span className="text-sm text-muted-foreground">Ingen brugere fundet.</span>
            )}
            {users.map((u) => {
              const selected = config.userIds.includes(u.id);
              return (
                <Button
                  key={u.id}
                  type="button"
                  size="sm"
                  variant={selected ? "default" : "outline"}
                  onClick={() => toggleUser(u.id)}
                >
                  {u.fullName}
                </Button>
              );
            })}
          </div>
        </div>

        <div>
          <h4 className="text-sm font-medium mb-2">Modtagere — roller</h4>
          <p className="text-xs text-muted-foreground mb-2">
            Alle med den valgte rolle i virksomheden får e-mail.
          </p>
          <div className="flex flex-wrap gap-2">
            {roles.map((r) => {
              const selected = config.roleCodes.includes(r.code);
              return (
                <Button
                  key={r.id}
                  type="button"
                  size="sm"
                  variant={selected ? "default" : "outline"}
                  onClick={() => toggleRole(r.code)}
                >
                  {ROLE_LABELS[r.code] || r.name || r.code}
                </Button>
              );
            })}
          </div>
        </div>

        <div>
          <h4 className="text-sm font-medium mb-2">Eksterne e-mailadresser</h4>
          <p className="text-xs text-muted-foreground mb-2">
            Valgfrit — fx en fælles postkasse uden for Maskiina.
          </p>
          <div className="flex gap-2">
            <Input
              type="email"
              placeholder="navn@firma.gl"
              value={externalInput}
              onChange={(e) => setExternalInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addExternal();
                }
              }}
            />
            <Button type="button" variant="outline" onClick={addExternal}>
              <AtSign className="w-4 h-4 mr-1" />
              Tilføj
            </Button>
          </div>
          {config.externalEmails.length > 0 && (
            <div className="flex flex-wrap gap-2 mt-2">
              {config.externalEmails.map((email) => (
                <Badge key={email} variant="secondary" className="gap-1 pr-1">
                  {email}
                  <button
                    type="button"
                    className="ml-1 rounded-full p-0.5 hover:bg-muted"
                    onClick={() => removeExternal(email)}
                    aria-label={`Fjern ${email}`}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </Badge>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex justify-end pt-2">
        <Button onClick={save} disabled={saving}>
          {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
          Gem
        </Button>
      </div>
    </div>
  );
};

export default TimeEntryNotificationSettings;
