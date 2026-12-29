import Link from 'next/link';
import { formatDate, formatNumber } from '../../src/labels.ts';
import { openPanel } from '../../src/panel.ts';
import { canRepair } from '../../src/services.ts';
import { ActionForm } from './action-form.tsx';
import { createProject, switchAgent } from './actions.ts';

export default async function ProjectsPage() {
  const { store } = await openPanel();
  const [projects, enabled] = await Promise.all([store.listProjects(), store.isAgentEnabled()]);
  return (
    <>
      <h1>Proyectos</h1>
      {projects.length === 0 && (
        <p>Todavía no hay proyectos. Crea el primero para obtener la clave que usará su SDK.</p>
      )}
      <ul className="rows">
        {projects.map((project) => (
          <li key={project.id}>
            <Link href={`/projects/${project.id}`}>
              <span className="tally">{formatNumber(project.activeGroups)}</span>
              <span className="what">
                <strong>{project.name}</strong>
                <span>
                  {project.activeGroups === 1 ? 'error activo' : 'errores activos'}
                  {project.lastSeenAt && `, el último el ${formatDate(project.lastSeenAt)}`}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <section>
        <h2>Reparaciones automáticas</h2>
        <p>
          <span className={`state ${enabled ? 'resolved' : ''}`}>
            {enabled ? 'Encendidas' : 'Apagadas'}
          </span>
          {enabled
            ? 'Al apagarlas no empieza ninguna más. Las que están en marcha terminan.'
            : 'Los errores esperan en la cola y no se repara ninguno.'}
        </p>
        {!canRepair() && (
          <p>Faltan ajustes para conectar el agente, así que de momento no se repara nada.</p>
        )}
        <ActionForm
          action={switchAgent}
          values={{ enabled: enabled ? 'no' : 'yes' }}
          submit={enabled ? 'Apagar' : 'Encender'}
        />
      </section>
      <section>
        <h2>Añadir un proyecto</h2>
        <ActionForm action={createProject} submit="Crear proyecto">
          <label>
            Nombre
            <input name="name" required maxLength={100} autoComplete="off" />
          </label>
        </ActionForm>
      </section>
    </>
  );
}
