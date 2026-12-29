import Link from 'next/link';
import type { ReactNode } from 'react';

export default function PanelLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="top">
        <Link href="/">CatchFix</Link>
        <form action="/api/auth/logout" method="post">
          <button type="submit" className="quiet">
            Salir
          </button>
        </form>
      </header>
      <main>{children}</main>
    </>
  );
}
