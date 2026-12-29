import Link from 'next/link';

export default function NotFound() {
  return (
    <>
      <h1>No existe</h1>
      <p>
        Esta página no existe o el error se ha eliminado. <Link href="/">Ver los proyectos</Link>
      </p>
    </>
  );
}
