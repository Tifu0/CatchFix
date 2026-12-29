'use server';

import { randomBytes } from 'node:crypto';
import { formatApiKey, hashApiKey, setIgnored, transition } from '@catchfix/domain';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { openPanel } from '../../src/panel.ts';
import { parseRepository, toProjectId } from '../../src/panel-input.ts';
import { inBackground, launchAllRepairs, launchRepair } from '../../src/services.ts';

export interface ActionState {
  readonly error?: string;
  /** Shown once. Only its hash is stored. */
  readonly key?: string;
}

const CHANGED = { error: 'El grupo ha cambiado mientras tanto. Recarga la página.' };

const readText = (form: FormData, name: string) => String(form.get(name) ?? '').trim();

export async function createProject(_: ActionState, form: FormData): Promise<ActionState> {
  const { store } = await openPanel();
  const name = readText(form, 'name').slice(0, 100);
  const id = toProjectId(name);
  if (id === null) return { error: 'El nombre necesita al menos una letra o un número.' };
  const key = formatApiKey(randomBytes(32));
  const created = await store.createProject({ id, name, keyHash: hashApiKey(key) });
  if (!created) return { error: 'Ya hay un proyecto con ese nombre.' };
  revalidatePath('/');
  return { key };
}

export async function changeRepository(_: ActionState, form: FormData): Promise<ActionState> {
  const { store } = await openPanel();
  const text = readText(form, 'repository');
  const repository = parseRepository(text);
  if (text !== '' && repository === null) {
    return { error: 'Escribe el repositorio como propietario/nombre, o pega su dirección.' };
  }
  const changed = await store.setRepository(readText(form, 'project'), repository);
  revalidatePath('/', 'layout');
  return changed ? {} : { error: 'Ese proyecto ya no existe.' };
}

export async function replaceKey(_: ActionState, form: FormData): Promise<ActionState> {
  const { store } = await openPanel();
  const key = formatApiKey(randomBytes(32));
  const replaced = await store.replaceKey(readText(form, 'project'), hashApiKey(key));
  return replaced ? { key } : { error: 'Ese proyecto ya no existe.' };
}

export async function changeIgnored(_: ActionState, form: FormData): Promise<ActionState> {
  const { store } = await openPanel();
  const id = readText(form, 'group');
  const ignored = readText(form, 'ignored') === 'yes';
  const changed = await store.changeGroup(id, (group) => setIgnored(group, ignored));
  revalidatePath('/', 'layout');
  return changed ? {} : CHANGED;
}

export async function resolveGroup(_: ActionState, form: FormData): Promise<ActionState> {
  const { store } = await openPanel();
  const commit = readText(form, 'commit').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    return { error: 'Pega el SHA completo del commit, con sus 40 caracteres.' };
  }
  const changed = await store.changeGroup(readText(form, 'group'), (group) => {
    const result = transition(group, { type: 'resolved_manually', commit });
    return result.ok ? result.group : null;
  });
  revalidatePath('/', 'layout');
  return changed ? {} : CHANGED;
}

export async function requestRepair(_: ActionState, form: FormData): Promise<ActionState> {
  const { store } = await openPanel();
  const group = readText(form, 'group');
  const queued = await store.requestRun(group, new Date());
  const projectId = queued && (await store.findGroup(group))?.projectId;
  if (projectId) after(() => inBackground(() => launchRepair(projectId)));
  revalidatePath('/', 'layout');
  return queued ? {} : { error: 'Este error ya no está abierto o no conserva ningún evento.' };
}

export async function switchAgent(_: ActionState, form: FormData): Promise<ActionState> {
  const { store } = await openPanel();
  const enabled = readText(form, 'enabled') === 'yes';
  await store.setAgentEnabled(enabled);
  if (enabled) after(() => inBackground(launchAllRepairs));
  revalidatePath('/', 'layout');
  return {};
}

export async function reopenGroup(_: ActionState, form: FormData): Promise<ActionState> {
  const { store } = await openPanel();
  const changed = await store.changeGroup(readText(form, 'group'), (group) => {
    const result = transition(group, { type: 'retry_requested' });
    return result.ok ? result.group : null;
  });
  revalidatePath('/', 'layout');
  return changed ? {} : CHANGED;
}
