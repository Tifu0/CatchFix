import type { Component } from '@catchfix/contracts';
import type { FingerprintBasis, GroupState, GroupView } from '@catchfix/domain';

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

const dateFormat = new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Madrid',
});
const numberFormat = new Intl.NumberFormat('es-ES');

export const formatDate = (iso: string) => dateFormat.format(new Date(iso));
export const formatNumber = (value: number) => numberFormat.format(value);
export const shortCommit = (commit: string) => commit.slice(0, 7);
