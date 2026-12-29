import type { Metadata } from 'next';
import { readSettings } from '../../src/auth/settings.ts';

export const metadata: Metadata = { title: 'Entrar' };

const ERRORS: Readonly<Record<string, string>> = {
  failed: 'No se ha podido completar la entrada con GitHub. Inténtalo de nuevo.',
  not_allowed: 'Esta cuenta de GitHub no tiene acceso a este panel.',
};

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { error } = await searchParams;
  const message = typeof error === 'string' && Object.hasOwn(ERRORS, error) ? ERRORS[error] : null;
  return (
    <main className="login">
      <h1>CatchFix</h1>
      {message && <p role="alert">{message}</p>}
      {readSettings(process.env) ? (
        // Not a `Link`: it would ask for the address in advance and start a sign-in by itself.
        <a className="button" href="/api/auth/login">
          Entrar con GitHub
        </a>
      ) : (
        <p>El acceso todavía no está configurado. Faltan variables de entorno del panel.</p>
      )}
    </main>
  );
}
