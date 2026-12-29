import type { Component } from '@catchfix/contracts';
import type { FingerprintBasis, GroupState, GroupView, RunSummary } from '@catchfix/domain';

export const STATES: Readonly<Record<GroupState, string>> = {
  open: 'Abierto',
  fixing: 'En reparación',
  proposed: 'Arreglo propuesto',
  resolved: 'Resuelto',
  needs_human: 'Necesita revisión',
};

export const VIEWS: Readonly<Record<GroupView, string>> = {
  active: 'Activos',
  resolved: 'Resueltos',
  ignored: 'Ignorados',
};

export const COMPONENTS: Readonly<Record<Component, string>> = {
  backend: 'Backend',
  'web-server': 'Servidor web',
  browser: 'Navegador',
};

/** Why the agent would not find the code by itself. */
export const NOTICES: Readonly<Record<FingerprintBasis, string | null>> = {
  app: null,
  library: 'La traza solo pasa por librerías, no por código del proyecto.',
  message: 'El error llegó sin traza.',
  untranslated: 'La traza es de código comprimido y no hay source map para traducirla.',
};

const OUTCOMES: Readonly<Record<NonNullable<RunSummary['outcome']>, string>> = {
  proposed: 'Propuso un arreglo',
  not_reproduced: 'No consiguió reproducir el error',
  rejected: 'Su arreglo no pasó las comprobaciones',
  failed: 'Terminó sin arreglo',
  expired: 'Superó el tiempo máximo',
};

export function describeRun({ outcome, startedAt, queuedAt, retryAt, endedAt }: RunSummary) {
  if (outcome && endedAt) return `${OUTCOMES[outcome]}, ${formatDate(endedAt)}`;
  if (startedAt) return `En marcha desde el ${formatDate(startedAt)}`;
  if (retryAt) return `En cola, sin cuota hasta el ${formatDate(retryAt)}`;
  return `En cola desde el ${formatDate(queuedAt)}`;
}

const dateFormat = new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Madrid',
});
const numberFormat = new Intl.NumberFormat('es-ES');

export const formatDate = (iso: string) => dateFormat.format(new Date(iso));
export const formatNumber = (value: number) => numberFormat.format(value);
export const shortCommit = (commit: string) => commit.slice(0, 7);
