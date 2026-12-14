import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { RefreshButton, RemoveButton } from "@/components/action-forms";
import { Timeline } from "@/components/timeline";
import { When } from "@/components/visuals";
import { tailsFor } from "@/lib/address";
import { canManage } from "@/lib/admin";
import { ago } from "@/lib/format";
import { intervals, type Interval } from "@/lib/ledger";
import { findProject, getLedger, getRegistry } from "@/lib/store";
import type { IntervalStatus, TimelineInterval } from "@/lib/timeline";

const DAY = 86_400_000;

function statusOf(it: Interval, now: number): IntervalStatus {
  if (it.dep.deletedAt !== undefined) return "deleted";
  if (it.to === null) return "live";
  if (it.dep.expiration !== undefined && it.dep.expiration - now < 7 * DAY) return "expiring";
  return "retained";
}

export default function ProjectPage(props: PageProps<"/p/[project]">) {
  return (
    <Suspense fallback={<p className="text-copy-16 text-gray-900">Loading history…</p>}>
      <Project params={props.params} />
    </Suspense>
  );
}

/** Reads one project's history. Not a component, so it may read the clock. */
async function loadProject(name: string) {
  const registry = await getRegistry({ fresh: true });
  const project = findProject(registry, name);
  if (!project) return null;

  const ledger = await getLedger(project.id, { fresh: true });
  const now = Date.now();

  // Only what the browser needs to draw the timeline. No secrets, no URLs to deployments.
  const history: TimelineInterval[] = intervals(ledger).map((it) => ({
    key: it.dep.key,
    from: it.from,
    to: it.to,
    status: statusOf(it, now),
    source: it.source,
    sha: it.dep.sha,
    message: it.dep.message,
    author: it.dep.author,
    commitUrl: it.dep.repoUrl && it.dep.sha ? `${it.dep.repoUrl}/commit/${it.dep.sha}` : undefined,
  }));

  // Every form of address the project has, the preferred one first.
  const tails = tailsFor(project, registry.hostDomain?.domain);

  return { project, ledger, now, history, tails };
}

async function Project({ params }: { params: PageProps<"/p/[project]">["params"] }) {
  const { project: name } = await params;
  await connection();

  const data = await loadProject(decodeURIComponent(name));
  if (!data) notFound();
  const { project, ledger, now, history, tails } = data;

  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <Link href="/" className="text-label-14 text-gray-900 no-underline hover:text-gray-1000">
            ← Projects
          </Link>
          <h1 className="text-heading-32">{project.name}</h1>
          <p className="text-label-14-mono text-gray-900">
            <a href={`https://${project.host}`} target="_blank" rel="noopener" className="text-gray-1000">
              {project.host}
            </a>
            {tails[0] && (
              <>
                {"  ·  "}
                <When />
                {tails[0]}
              </>
            )}
          </p>
          {tails.slice(1).map((tail) => (
            <p key={tail} className="text-label-14-mono text-gray-900">
              <span className="text-label-14">also </span>
              <When />
              {tail}
            </p>
          ))}
          <p className="text-copy-14 text-gray-900">
            {history.length} production changes recorded
            {ledger.updatedAt > 0 && <> · updated {ago(ledger.updatedAt, now)}</>}
            {!project.allowWrites && <> · no writes or cookies forwarded</>}
          </p>
        </div>
        {canManage() && (
          <div className="flex shrink-0 items-start gap-2">
            <RefreshButton project={project.name} />
            <RemoveButton project={project.name} />
          </div>
        )}
      </section>

      <section>
        {!tails[0] ? (
          <div className="rounded-lg border border-gray-300 px-4 py-8 text-center">
            <p className="text-copy-16 text-gray-900">
              This project has no address yet. Run{" "}
              <span className="text-label-14-mono text-gray-1000">pnpm wayback add {project.name}</span>.
            </p>
          </div>
        ) : history.length === 0 ? (
          <div className="rounded-lg border border-gray-300 px-4 py-8 text-center">
            <p className="text-copy-16 text-gray-900">
              Nothing recorded yet. History appears after the first refresh.
            </p>
          </div>
        ) : (
          <Timeline intervals={history} tail={tails[0]} now={now} />
        )}
      </section>
    </div>
  );
}
