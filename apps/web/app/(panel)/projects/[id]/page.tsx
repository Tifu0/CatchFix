import { DEFAULT_LIMITS, type GroupView } from '@catchfix/domain';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  COMPONENTS,
  describeRun,
  formatDate,
  formatNumber,
  STATES,
  VIEWS,
} from '../../../../src/labels.ts';
import { openPanel } from '../../../../src/panel.ts';
import { parsePage, parseView } from '../../../../src/panel-input.ts';
import { ActionForm } from '../../action-form.tsx';
import { changeRepository, replaceKey } from '../../actions.ts';

const PAGE_SIZE = 50;

export const metadata: Metadata = { title: 'Errores' };

export default async function ProjectPage({ params, searchParams }: PageProps<'/projects/[id]'>) {
  const { store } = await openPanel();
  const { id } = await params;
  const query = await searchParams;
  const view = parseView(query['view']);
  const page = parsePage(query['page']);
  const [projects, { groups, total }, runs] = await Promise.all([
    store.listProjects(),
    store.listGroups(id, { view, page }),
    store.findProjectRuns(id, new Date()),
  ]);
  const project = projects.find((candidate) => candidate.id === id);
  if (!project) notFound();
  const addressOf = (to: GroupView, number = 1) => `/projects/${id}?view=${to}&page=${number}`;

  const pending = [...runs.running, ...runs.queued];

  return (
    <>
      <h1>{project.name}</h1>
      <nav className="views" aria-label="Errores">
        {(Object.keys(VIEWS) as GroupView[]).map((name) => (
          <Link key={name} href={addressOf(name)} aria-current={name === view ? 'page' : undefined}>
            {VIEWS[name]}
          </Link>
        ))}
      </nav>
      {groups.length === 0 && (
        <p>
          {view === 'active'
            ? 'No hay errores activos. Aparecerán aquí en cuanto el SDK envíe uno.'
            : 'No hay ninguno.'}
        </p>
      )}
      <ul className="rows">
        {groups.map((group) => (
          <li key={group.id}>
            <Link href={`/groups/${group.id}`}>
              <span className="tally">{formatNumber(group.occurrences)}</span>
              <span className="what">
                <strong>{group.errorType}</strong>
                <span className="message">{group.message || 'Sin mensaje'}</span>
                <span>
                  <span className={`state ${group.state}`}>{STATES[group.state]}</span>
                  {`${COMPONENTS[group.component]}, ${formatDate(group.lastSeenAt)}`}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {total > PAGE_SIZE && (
        <nav className="pages" aria-label="Páginas">
          {page > 1 && <Link href={addressOf(view, page - 1)}>Más recientes</Link>}
          {page * PAGE_SIZE < total && <Link href={addressOf(view, page + 1)}>Más antiguos</Link>}
        </nav>
      )}
      <section>
        <h2>Cola de reparaciones</h2>
        <p>
          Hoy han empezado {runs.startedToday} de {DEFAULT_LIMITS.dailyRuns}. El día cambia a
          medianoche UTC.
        </p>
        {pending.length === 0 && <p>No hay ninguna reparación pendiente.</p>}
        <ol className="rows">
          {pending.map((run, index) => (
            <li key={run.id}>
              <Link href={`/groups/${run.groupId}`}>
                <span className="tally">{index + 1}</span>
                <span className="what">
                  <strong>{run.errorType}</strong>
                  <span>
                    {describeRun(run)}
                    {run.trigger === 'manual' && ', pedida a mano'}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </section>
      <section>
        <h2>Repositorio</h2>
        <p>
          Sirve para saber si un error ha vuelto después de arreglarlo. La GitHub App de CatchFix
          tiene que estar instalada en él.
        </p>
        <ActionForm action={changeRepository} values={{ project: id }} submit="Guardar repositorio">
          <label>
            Repositorio de GitHub
            <input
              name="repository"
              key={project.repository}
              defaultValue={project.repository ?? ''}
              placeholder="propietario/nombre"
              maxLength={200}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        </ActionForm>
      </section>
      <section>
        <h2>Clave del SDK</h2>
        {/* Two steps, because a click by mistake would silence the project. */}
        <details>
          <summary>La he perdido o se ha filtrado</summary>
          <p>
            Al cambiarla, la anterior deja de funcionar en ese momento. El proyecto no podrá enviar
            errores hasta que tenga la nueva.
          </p>
          <ActionForm action={replaceKey} values={{ project: id }} submit="Cambiar la clave" />
        </details>
      </section>
    </>
  );
}
