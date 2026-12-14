import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { AddProjectForm, RegisterWebhookButton } from "@/components/action-forms";
import { ChangeSparkline, StatusDot, TimelineMotif, When } from "@/components/visuals";
import { tailsFor } from "@/lib/address";
import { adminEnabled, canManage } from "@/lib/admin";
import { ago, duration } from "@/lib/format";
import { intervals } from "@/lib/ledger";
import { getLedger, getRegistry } from "@/lib/store";

const SPARK_WINDOW_MS = 30 * 86_400_000;

const FORMATS = [
  { label: "A date (end of that UTC day)", example: "2026-12-01" },
  { label: "A UTC time, to the minute or second", example: "2026-12-01t1432" },
  { label: "Relative to now: m, h, d or w", example: "7d-ago" },
  { label: "One exact deployment", example: "dpl-kyppdhqrj" },
  { label: "The deployment built from a commit", example: "sha-ad108fe" },
  { label: "Whatever is live now", example: "latest" },
];

export default function Home() {
  return (
    <div className="flex flex-col gap-14">
      <section className="flex flex-col gap-4">
        <h1 className="text-heading-32">Open production as it was</h1>
        <p className="text-copy-16 text-gray-900">
          Put a date in front of a project&apos;s name and Wayback sends you to the deployment that
          was live then. It routes to deployments Vercel still retains and keeps no copy of your
          site, so a deployment the retention policy has deleted shows a record of what it was, not
          the page.
        </p>
        <div className="pt-2">
          <TimelineMotif />
        </div>
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-heading-20">Projects</h2>
        <Suspense fallback={<p className="text-copy-16 text-gray-900">Loading projects…</p>}>
          <Projects />
        </Suspense>
      </section>

      {adminEnabled() && (
        <section className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading-20">Track a project</h2>
            <p className="text-copy-16 text-gray-900">
              Wayback creates a bypass secret on the project and records its production history.
              Its addresses are covered by one shared wildcard, so there is no domain or DNS to
              set up.
            </p>
          </div>
          {canManage() ? (
            <AddProjectForm />
          ) : (
            <div className="rounded-lg border border-gray-300 px-4 py-4">
              <p className="text-copy-16 text-gray-900">
                This deployment has no{" "}
                <span className="text-label-14-mono text-gray-1000">WAYBACK_VERCEL_TOKEN</span>, so it
                cannot call the Vercel API itself. Add one, or run this from the repo with your
                Vercel CLI login:
              </p>
              <p className="text-label-14-mono mt-3 text-gray-1000">
                <span className="text-gray-900 select-none">$ </span>pnpm wayback add &lt;project&gt;
              </p>
            </div>
          )}
        </section>
      )}

      <section className="flex flex-col gap-4">
        <h2 className="text-heading-20">Addresses</h2>
        <div className="overflow-hidden rounded-lg border border-gray-300">
          {FORMATS.map((f, i) => (
            <div
              key={f.example}
              className={`flex flex-col gap-1 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6 ${
                i > 0 ? "border-t border-gray-300" : ""
              }`}
            >
              <span className="text-copy-16 text-gray-900">{f.label}</span>
              <span className="text-label-14-mono sm:whitespace-nowrap">
                <span className="text-gray-1000">{f.example}</span>
                <span className="text-gray-900">--&lt;project&gt;.&lt;domain&gt;</span>
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/** Reads the registry and each project's history. Not a component, so it may read the clock. */
async function loadProjects() {
  const registry = await getRegistry({ fresh: true });
  const now = Date.now();
  const windowStart = now - SPARK_WINDOW_MS;
  const rows = await Promise.all(
    registry.projects.map(async (project) => {
      const list = intervals(await getLedger(project.id, { fresh: true }));
      const retained = list.filter((it) => it.dep.deletedAt === undefined);
      return {
        project,
        // The preferred form of address: on the shared domain if there is one.
        tail: tailsFor(project, registry.hostDomain?.domain)[0],
        changes: list.length,
        deleted: list.length - retained.length,
        oldest: retained[0]?.from,
        current: list[list.length - 1],
        // Where each production change of the last 30 days falls, from 0 to 1.
        marks: list
          .filter((it) => it.from >= windowStart)
          .map((it) => (it.from - windowStart) / SPARK_WINDOW_MS),
      };
    }),
  );
  return { registry, now, rows };
}

async function Projects() {
  // Read on every request: the list changes when a project is added.
  await connection();

  let data;
  try {
    data = await loadProjects();
  } catch (error) {
    return (
      <p className="text-copy-16 text-red-700">
        Could not read the registry: {error instanceof Error ? error.message : String(error)}
      </p>
    );
  }
  const { registry, now, rows } = data;

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-gray-300 px-4 py-8 text-center">
        <p className="text-copy-16 text-gray-900">No projects yet. Track one below.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="overflow-hidden rounded-lg border border-gray-300">
        {rows.map(({ project, tail, changes, deleted, oldest, current, marks }, i) => (
          <Link
            key={project.id}
            href={`/p/${project.name}`}
            className={`flex flex-col gap-2.5 px-4 py-4 no-underline transition-colors hover:bg-gray-100 ${
              i > 0 ? "border-t border-gray-300" : ""
            }`}
          >
            <div className="flex items-center justify-between gap-6">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-heading-16">{project.name}</span>
                <span className="text-label-14-mono truncate text-gray-900">
                  {tail ? (
                    <>
                      <When />
                      {tail}
                    </>
                  ) : (
                    project.host
                  )}
                </span>
              </div>
              <span className="hidden sm:block" title="Production changes, last 30 days">
                <ChangeSparkline marks={marks} />
              </span>
            </div>
            <div className="text-label-14 flex flex-wrap gap-x-5 gap-y-1 text-gray-900">
              <span>
                <span className="text-gray-1000">{changes}</span> production changes
              </span>
              {oldest !== undefined && (
                <span>
                  goes back <span className="text-gray-1000">{duration(now - oldest)}</span>
                </span>
              )}
              {deleted > 0 && (
                <span>
                  <span className="text-gray-1000">{deleted}</span> deleted
                </span>
              )}
              {current && (
                <span>
                  last change <span className="text-gray-1000">{ago(current.from, now)}</span>
                </span>
              )}
            </div>
          </Link>
        ))}
      </div>

      <div className="text-copy-14 flex items-start gap-2.5 text-gray-900">
        {registry.webhook ? (
          <>
            <span className="flex h-5 items-center">
              <StatusDot tone="green" />
            </span>
            <span>
              Promotions and rollbacks arrive by webhook, with a refresh every 15 minutes as a
              backstop.
            </span>
          </>
        ) : (
          <>
            <span className="flex h-5 items-center">
              <StatusDot tone="amber" />
            </span>
            <span className="flex flex-wrap items-center gap-3">
              No webhook registered. History updates every 15 minutes, and rollback times are
              approximate.
              {canManage() && <RegisterWebhookButton />}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
