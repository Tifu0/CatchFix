'use client';

import { type ReactNode, useActionState } from 'react';
import type { ActionState } from './actions.ts';

interface ActionFormProps {
  readonly action: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** Values that the person does not type. */
  readonly values?: Readonly<Record<string, string>>;
  readonly submit: string;
  readonly quiet?: boolean;
  readonly children?: ReactNode;
}

/** A form that shows the error of its action, or the key that it created. */
export function ActionForm({ action, values = {}, submit, quiet, children }: ActionFormProps) {
  const [state, formAction, pending] = useActionState(action, {});
  return (
    <form action={formAction} className="action">
      {Object.entries(values).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      <button type="submit" disabled={pending} className={quiet ? 'quiet' : undefined}>
        {submit}
      </button>
      {state.error && <p role="alert">{state.error}</p>}
      {state.key && (
        <div className="key" role="status">
          <p>
            Copia la clave ahora, porque no se volverá a mostrar. Guárdala en el proyecto como{' '}
            <code>CATCHFIX_API_KEY</code>.
          </p>
          <code>{state.key}</code>
        </div>
      )}
    </form>
  );
}
