/**
 * Adding and removing tracked projects. Adding a project is one idempotent job:
 * it can be run again safely if a step fails part of the way through.
 */

import { del } from "@vercel/blob";
import { env } from "./config";
import { findProject, getRegistry, updateRegistry, type TrackedProject } from "./store";
import { refreshProject, type RefreshResult } from "./sync";
import {
  addProjectDomain,
  createBypassSecret,
  createDnsRecord,
  createWebhook,
  deleteDnsRecord,
  deleteWebhook,
  getDomainConfig,
  getProject,
  listDnsRecords,
  listProjectDomains,
  removeProjectDomain,
  revokeBypassSecret,
  VercelApiError,
  type ApiProjectDomain,
} from "./vercel";

export type Step = { name: string; status: "done" | "skipped" | "manual" | "failed"; detail: string };

export type OnboardResult = {
  project: TrackedProject;
  steps: Step[];
  /** Records to add by hand when the zone is not on Vercel DNS. */
  manualDns?: { type: string; name: string; value: string }[];
  ledger?: RefreshResult;
};

/**
 * Picks the host visitors actually use: a custom domain that is not a redirect
 * and is not tied to a branch or custom environment.
 */
export function pickProductionHost(domains: ApiProjectDomain[]): ApiProjectDomain | undefined {
  const candidates = domains.filter(
    (d) => !d.redirect && !d.gitBranch && !d.customEnvironmentId && d.apexName !== "vercel.app",
  );
  // Prefer the domain that other domains redirect to, such as www over the apex.
  const targets = new Set(domains.map((d) => d.redirect).filter(Boolean));
  return candidates.find((d) => targets.has(d.name)) ?? candidates[0];
}

/** `www.phil.bingo` and `phil.bingo` both become `wayback.phil.bingo`. */
export function suffixForHost(host: string): string {
  return `wayback.${host.replace(/^www\./, "")}`;
}

/** The record name relative to its zone: `*.wayback.gonzo` in `phil.bingo`. */
export function recordName(domain: string, zone: string): string {
  return domain.endsWith(`.${zone}`) ? domain.slice(0, -(zone.length + 1)) : domain;
}

export async function onboardProject(idOrName: string): Promise<OnboardResult> {
  const steps: Step[] = [];
  const registry = await getRegistry({ fresh: true });
  const apiProject = await getProject(idOrName);

  if (apiProject.id === env.projectId()) {
    throw new Error("Wayback cannot track itself.");
  }

  const existing = findProject(registry, apiProject.id);
  const domains = await listProjectDomains(apiProject.id);
  const production = pickProductionHost(domains);
  if (!production) {
    throw new Error(
      `${apiProject.name} has no custom production domain. Wayback hostnames live under the project's own domain, so it needs one.`,
    );
  }

  const host = production.name;
  const suffix = suffixForHost(host);
  const domain = `*.${suffix}`;
  const zone = production.apexName;

  // 1. A bypass secret of its own, so it can be revoked without touching anything else.
  let bypassSecret = existing?.bypassSecret;
  if (bypassSecret) {
    steps.push({ name: "Bypass secret", status: "skipped", detail: "Already created." });
  } else {
    bypassSecret = await createBypassSecret(apiProject.id, "Wayback time-travel router");
    steps.push({
      name: "Bypass secret",
      status: "done",
      detail: `Created a Protection Bypass for Automation secret on ${apiProject.name}.`,
    });
  }

  const project: TrackedProject = {
    id: apiProject.id,
    name: apiProject.name,
    host,
    suffix,
    domain,
    zone,
    bypassSecret,
    dnsRecordId: existing?.dnsRecordId,
    repoUrl:
      apiProject.link?.type === "github" && apiProject.link.org && apiProject.link.repo
        ? `https://github.com/${apiProject.link.org}/${apiProject.link.repo}`
        : existing?.repoUrl,
    allowWrites: existing?.allowWrites,
    addedAt: existing?.addedAt ?? Date.now(),
  };

  // Save as soon as the secret exists, so a later failure cannot orphan it.
  await upsert(project);

  // 2. Attach the wildcard to the Wayback project.
  try {
    await addProjectDomain(env.projectId(), domain);
    steps.push({ name: "Wildcard domain", status: "done", detail: `Added ${domain} to Wayback.` });
  } catch (error) {
    if (error instanceof VercelApiError && /already/i.test(`${error.code} ${error.message}`)) {
      steps.push({ name: "Wildcard domain", status: "skipped", detail: `${domain} is already attached.` });
    } else {
      throw error;
    }
  }

  // 3. DNS. On Vercel nameservers this is automatic or one API call.
  let manualDns: OnboardResult["manualDns"];
  const config = await getDomainConfig(domain, env.projectId());
  if (!config.misconfigured) {
    steps.push({ name: "DNS", status: "skipped", detail: "Already resolves to Vercel." });
  } else {
    const cname = (config.recommendedCNAME ?? []).sort((a, b) => a.rank - b.rank)[0]?.value ?? "cname.vercel-dns.com.";
    const value = cname.replace(/\.$/, "");
    const name = recordName(domain, zone);
    try {
      const records = await listDnsRecords(zone);
      const present = records.find((r) => r.name === name && r.type === "CNAME");
      if (present) {
        project.dnsRecordId = project.dnsRecordId ?? present.id;
        steps.push({ name: "DNS", status: "skipped", detail: `CNAME ${name}.${zone} already exists.` });
      } else {
        project.dnsRecordId = await createDnsRecord(zone, {
          name,
          type: "CNAME",
          value,
          comment: `Wayback time-travel router for ${apiProject.name}`,
        });
        steps.push({ name: "DNS", status: "done", detail: `Created CNAME ${name}.${zone} → ${value}.` });
      }
      await upsert(project);
    } catch (error) {
      // The zone is hosted elsewhere, so Wayback cannot write to it.
      manualDns = [
        { type: "CNAME", name: `${name}.${zone}`, value: `${value}.` },
        { type: "NS", name: `_acme-challenge.${suffix}`, value: "ns1.vercel-dns.com." },
        { type: "NS", name: `_acme-challenge.${suffix}`, value: "ns2.vercel-dns.com." },
      ];
      steps.push({
        name: "DNS",
        status: "manual",
        detail: `${zone} is not on Vercel DNS (${error instanceof Error ? error.message : "write failed"}). Add the records by hand.`,
      });
    }
  }

  // 4. Fill in the history.
  let ledger: RefreshResult | undefined;
  try {
    ledger = await refreshProject(project);
    steps.push({
      name: "Ledger",
      status: "done",
      detail: `Recorded ${ledger.events} production changes across ${ledger.deployments} deployments.`,
    });
  } catch (error) {
    steps.push({
      name: "Ledger",
      status: "failed",
      detail: error instanceof Error ? error.message : String(error),
    });
  }

  return { project, steps, manualDns, ledger };
}

/** Saves one project without touching anything else another writer may have changed. */
async function upsert(project: TrackedProject): Promise<void> {
  await updateRegistry((registry) => {
    const index = registry.projects.findIndex((p) => p.id === project.id);
    if (index >= 0) registry.projects[index] = { ...project };
    else registry.projects.push({ ...project });
  });
}

/** Undoes everything onboarding did for one project. */
export async function offboardProject(idOrName: string): Promise<Step[]> {
  const registry = await getRegistry({ fresh: true });
  const project = findProject(registry, idOrName);
  if (!project) throw new Error(`${idOrName} is not tracked.`);

  const steps: Step[] = [];
  const attempt = async (name: string, detail: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      steps.push({ name, status: "done", detail });
    } catch (error) {
      steps.push({ name, status: "failed", detail: error instanceof Error ? error.message : String(error) });
    }
  };

  await attempt("Wildcard domain", `Removed ${project.domain} from Wayback.`, () =>
    removeProjectDomain(env.projectId(), project.domain),
  );
  if (project.dnsRecordId) {
    await attempt("DNS", `Deleted the CNAME record in ${project.zone}.`, () =>
      deleteDnsRecord(project.zone, project.dnsRecordId!),
    );
  }
  await attempt("Bypass secret", `Revoked Wayback's bypass secret on ${project.name}.`, () =>
    revokeBypassSecret(project.id, project.bypassSecret),
  );
  await attempt("Ledger", "Deleted the ledger.", () => del(`ledgers/${project.id}.json`));

  await updateRegistry((current) => {
    current.projects = current.projects.filter((p) => p.id !== project.id);
  });
  return steps;
}

/**
 * Registers the team-level webhook once. The URL carries Wayback's own bypass
 * secret as a query parameter, because the Wayback project is team-only and
 * Vercel's webhook sender cannot set a header.
 */
export async function ensureWebhook(origin: string): Promise<Step> {
  const registry = await getRegistry({ fresh: true });
  if (registry.webhook) {
    return { name: "Webhook", status: "skipped", detail: `Already registered (${registry.webhook.id}).` };
  }
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const url = new URL("/api/webhook", origin);
  if (bypass) url.searchParams.set("x-vercel-protection-bypass", bypass);
  const created = await createWebhook(url.toString());
  await updateRegistry((current) => {
    current.webhook = { id: created.id, secret: created.secret, url: `${origin}/api/webhook` };
  });
  return {
    name: "Webhook",
    status: "done",
    detail: `Registered ${created.id} for promotions, rollbacks and deletions.`,
  };
}

export async function removeWebhook(): Promise<Step> {
  const registry = await getRegistry({ fresh: true });
  if (!registry.webhook) return { name: "Webhook", status: "skipped", detail: "None registered." };
  await deleteWebhook(registry.webhook.id);
  await updateRegistry((current) => {
    delete current.webhook;
  });
  return { name: "Webhook", status: "done", detail: "Deleted." };
}
