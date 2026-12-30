import { api } from '@/lib/publicQr';

export type Recipients = { userIds?: string[]; roleCodes?: string[]; relations?: string[] };
export type RuleSchedule =
  | { frequency: 'interval'; intervalMinutes: number }
  | { frequency: 'daily' | 'weekdays'; time: string };
export type Escalation = { afterHours: number; recipientConfig: Recipients; severity?: string };

export interface AutomationRule {
  id: string | null;
  ruleType: string;
  name: string;
  description: string;
  supportsEscalation: boolean;
  version: number;
  enabled: boolean;
  conditions: { thresholdHours: number };
  schedule: RuleSchedule;
  recipientConfig: Recipients;
  emailEnabled: boolean;
  inAppEnabled: boolean;
  escalation: Escalation[];
  nextRunAt: string | null;
}

export interface AutomationStatus {
  timezone: string;
  workerOnline: boolean;
  emailSimulated: boolean;
  deadJobs: number;
  queuedJobs: number;
  approvers: { id: string; fullName: string }[];
}

export interface AutomationExecution {
  id: string;
  ruleName: string;
  triggerKind: string;
  status: string;
  scheduledFor: string;
  startedAt: string | null;
  attemptCount: number;
  matchedCount: number;
  deliveredCount: number;
  lastError: string | null;
}

export interface AutomationDelivery {
  id: string;
  ruleName: string;
  subjectName: string | null;
  recipientName: string | null;
  step: string;
  channel: 'email' | 'in_app';
  status: string;
  attemptCount: number;
  isSimulated: boolean;
  nextAttemptAt: string | null;
  lastError: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface InboxItem {
  id: string;
  severity: string;
  title: string;
  body: string;
  linkPath: string | null;
  readAt: string | null;
  createdAt: string;
}

export const saveRule = (r: AutomationRule, timezone: string) => {
  const body = {
    enabled: r.enabled,
    conditions: r.conditions,
    schedule: r.schedule,
    recipientConfig: r.recipientConfig,
    emailEnabled: r.emailEnabled,
    inAppEnabled: r.inAppEnabled,
    escalation: r.escalation,
    timezone,
  };
  return r.id
    ? api<AutomationRule>(`/automation/rules/${r.id}`, 'PATCH', { ...body, version: r.version })
    : api<AutomationRule>('/automation/rules', 'POST', { ...body, ruleType: r.ruleType });
};

export const formatTime = (value: string | null, timeZone?: string) =>
  value ? new Date(value).toLocaleString('da-DK', { dateStyle: 'short', timeStyle: 'short', timeZone }) : '–';
