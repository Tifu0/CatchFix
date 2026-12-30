import type { Frame } from '@catchfix/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  COMPONENTS,
  describeRun,
  formatDate,
  formatNumber,
  NOTICES,
  STATES,
  shortCommit,
} from '../../../../src/labels.ts';
import { openPanel } from '../../../../src/panel.ts';
import { ActionForm } from '../../action-form.tsx';
import { changeIgnored, reopenGroup, requestRepair, resolveGroup } from '../../actions.ts';

export const metadata: Metadata = { title: 'Error' };

export default async function GroupPage({ params }: PageProps<'/groups/[id]'>) {
  const { store } = await openPanel();
  const group = await store.findGroup((await params).id);
  if (!group) notFound();
  const [latest] = group.events;
  const notice = NOTICES[group.basis];
  const isUnresolved = group.state === 'open' || group.state === 'needs_human';

  const queued = group.runs.find((run) => run.startedAt === null);
  const canRequest =
    group.state === 'open' && !group.ignored && latest && queued?.trigger !== 'manual';

  return (
    <>
      <p>
        <Link href={`/projects/${group.projectId}`}>{group.projectName}</Link>
      </p>
      <h1 className="error-type">{group.errorType}</h1>
      <p className="message lead">{group.message || 'Sin mensaje'}</p>
      <dl>
        <div>
          <dt>Estado</dt>
          <dd>
            <span className={`state ${group.state}`}>{STATES[group.state]}</span>
            {group.ignored && 'Ignorado'}
          </dd>
        </div>
        <div>
          <dt>Veces</dt>
          <dd>{formatNumber(group.occurrences)}</dd>
        </div>
        <div>
          <dt>Origen</dt>
          <dd>{COMPONENTS[group.component]}</dd>
        </div>
        {latest?.page && (
          <div>
            <dt>Página de la última vez</dt>
            <dd>
              <code>{latest.page}</code>
            </dd>
          </div>
        )}
        <div>
          <dt>Primera vez</dt>
          <dd>{formatDate(group.firstSeenAt)}</dd>
        </div>
        <div>
          <dt>Última vez</dt>
          <dd>{formatDate(group.lastSeenAt)}</dd>
        </div>
        <div>
          <dt>{group.fixCommit ? 'Arreglado en' : 'Commits afectados'}</dt>
          <dd>
            {(group.fixCommit ? [group.fixCommit] : group.commits.slice(0, 5)).map((commit) => (
              <code key={commit} title={commit}>
                {shortCommit(commit)}
              </code>
            ))}
            {!group.fixCommit && group.commits.length > 5 && `y ${group.commits.length - 5} más`}
          </dd>
        </div>
      </dl>

      <section>
        <h2>Traza de la última vez</h2>
        {notice && <p>{notice}</p>}
        {latest ? <Stack frames={latest.frames} /> : <p>Ya no se conserva ningún evento.</p>}
      </section>

      <section>
        <h2>Reparaciones</h2>
        {group.runs.length === 0 && <p>Todavía no se ha intentado ninguna.</p>}
        {group.runs.length > 0 && (
          <ul className="runs">
            {group.runs.map((run) => (
              <li key={run.id}>
                {describeRun(run)}
                {run.trigger === 'manual' && ' (pedida a mano)'}
                {run.sessionUrl && (
                  <p>
                    <a href={run.sessionUrl} rel="noreferrer">
                      Ver la última sesión del agente
                    </a>
                  </p>
                )}
                {run.pullRequest !== null && <p>Pull request número {run.pullRequest}</p>}
                {run.diagnosis && <p className="diagnosis">{run.diagnosis}</p>}
              </li>
            ))}
          </ul>
        )}
        {canRequest && (
          <ActionForm
            action={requestRepair}
            values={{ group: group.id }}
            submit={queued ? 'Adelantar en la cola' : 'Pedir una reparación'}
          />
        )}
      </section>

      <section>
        <h2>Cambiar el estado</h2>
        {group.state === 'needs_human' && (
          <ActionForm action={reopenGroup} values={{ group: group.id }} submit="Volver a abrir" />
        )}
        {isUnresolved && (
          <ActionForm
            action={resolveGroup}
            values={{ group: group.id }}
            submit="Marcar como resuelto"
          >
            <label>
              Commit que lo arregla
              <input name="commit" required maxLength={60} autoComplete="off" spellCheck={false} />
            </label>
          </ActionForm>
        )}
        <ActionForm
          action={changeIgnored}
          values={{ group: group.id, ignored: group.ignored ? 'no' : 'yes' }}
          submit={group.ignored ? 'Dejar de ignorar' : 'Ignorar'}
          quiet
        />
      </section>
    </>
  );
}

interface Call {
  readonly frame: Frame;
  readonly position: number;
}

/** The first frame is the one that failed. Library frames in a row are folded. */
function Stack({ frames }: { frames: readonly Frame[] }) {
  const runs: Call[][] = [];
  frames.forEach((frame, position) => {
    const run = runs.at(-1);
    if (run?.[0]?.frame.inApp === frame.inApp) run.push({ frame, position });
    else runs.push([{ frame, position }]);
  });
  return (
    <ol className="stack">
      {runs.map((run) =>
        run[0]?.frame.inApp ? (
          run.map(({ frame, position }) => (
            <li key={position} className="own">
              <FrameLine frame={frame} />
            </li>
          ))
        ) : (
          <li key={run[0]?.position}>
            <details>
              <summary>
                {run.length === 1
                  ? '1 llamada de librerías'
                  : `${run.length} llamadas de librerías`}
              </summary>
              {run.map(({ frame, position }) => (
                <FrameLine key={position} frame={frame} />
              ))}
            </details>
          </li>
        ),
      )}
    </ol>
  );
}

const FrameLine = ({ frame }: { frame: Frame }) => (
  <div className="frame">
    <strong>{frame.function ?? 'Función sin nombre'}</strong>
    <span>
      {frame.file}
      {frame.line !== null && `:${frame.line}`}
    </span>
  </div>
);
