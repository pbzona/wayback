/**
 * Adding and removing tracked projects. Adding a project is one idempotent job:
 * it can be run again safely if a step fails part of the way through.
 */

import { del } from "@vercel/blob";
import { normalizeDomain, slugFor, tailsFor } from "./address";
import { env } from "./config";
import { findProject, getRegistry, updateRegistry, type HostDomain, type TrackedProject } from "./store";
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

export type ManualRecord = { type: string; name: string; value: string };

export type OnboardResult = {
  project: TrackedProject;
  steps: Step[];
  /** Records to add by hand when the zone is not on Vercel DNS. */
  manualDns?: ManualRecord[];
  ledger?: RefreshResult;
  /** Every form of address the project now has, preferred first: `--gonzo.wayback.example`. */
  tails: string[];
};

export type OnboardOptions = {
  /**
   * Also serve the project under its own domain, `<when>.wayback.<its host>`.
   * Once chosen it is kept. It is the only form there is until a shared domain
   * is set up.
   */
  ownDomain?: boolean;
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

/** The host to show for a project that has no custom production domain. */
function fallbackHost(domains: ApiProjectDomain[], projectName: string): string {
  const plain = domains.find((d) => !d.redirect && !d.gitBranch && !d.customEnvironmentId);
  return plain?.name ?? `${projectName}.vercel.app`;
}

/**
 * Attaches a wildcard to the Wayback project, or finds it if it is already
 * there. Returns the DNS zone it lives in.
 */
async function attachWildcard(wildcard: string): Promise<{ step: Step; zone: string }> {
  try {
    const added = await addProjectDomain(env.projectId(), wildcard);
    return { step: { name: "Wildcard domain", status: "done", detail: `Added ${wildcard} to Wayback.` }, zone: added.apexName };
  } catch (error) {
    if (!(error instanceof VercelApiError && /already/i.test(`${error.code} ${error.message}`))) throw error;
    const found = (await listProjectDomains(env.projectId())).find((d) => d.name === wildcard);
    // "Already in use" can also mean another project has it, which is a real failure.
    if (!found) throw error;
    return {
      step: { name: "Wildcard domain", status: "skipped", detail: `${wildcard} is already attached.` },
      zone: found.apexName,
    };
  }
}

/**
 * Makes an attached wildcard resolve. On Vercel nameservers this is automatic
 * or one API call. For a zone hosted elsewhere it returns the records to add by
 * hand, since Wayback cannot write to it.
 */
async function ensureWildcardDns(
  wildcard: string,
  zone: string,
  knownRecordId: string | undefined,
  comment: string,
): Promise<{ step: Step; recordId?: string; manualDns?: ManualRecord[] }> {
  const config = await getDomainConfig(wildcard, env.projectId());
  if (!config.misconfigured) {
    return { step: { name: "DNS", status: "skipped", detail: "Already resolves to Vercel." }, recordId: knownRecordId };
  }
  const cname = (config.recommendedCNAME ?? []).sort((a, b) => a.rank - b.rank)[0]?.value ?? "cname.vercel-dns.com.";
  const value = cname.replace(/\.$/, "");
  const name = recordName(wildcard, zone);
  try {
    const present = (await listDnsRecords(zone)).find((r) => r.name === name && r.type === "CNAME");
    if (present) {
      return {
        step: { name: "DNS", status: "skipped", detail: `CNAME ${name}.${zone} already exists.` },
        recordId: knownRecordId ?? present.id,
      };
    }
    const recordId = await createDnsRecord(zone, { name, type: "CNAME", value, comment });
    return { step: { name: "DNS", status: "done", detail: `Created CNAME ${name}.${zone} → ${value}.` }, recordId };
  } catch (error) {
    const base = wildcard.replace(/^\*\./, "");
    return {
      step: {
        name: "DNS",
        status: "manual",
        detail: `${zone} is not on Vercel DNS (${error instanceof Error ? error.message : "write failed"}). Add the records by hand.`,
      },
      recordId: knownRecordId,
      // The CNAME routes requests; the two NS records let Vercel issue the wildcard certificate.
      manualDns: [
        { type: "CNAME", name: `${name}.${zone}`, value: `${value}.` },
        { type: "NS", name: `_acme-challenge.${base}`, value: "ns1.vercel-dns.com." },
        { type: "NS", name: `_acme-challenge.${base}`, value: "ns2.vercel-dns.com." },
      ],
    };
  }
}

export type HostDomainResult = { hostDomain: HostDomain; steps: Step[]; manualDns?: ManualRecord[] };

/**
 * Sets the one domain that serves every project's dated hostnames, as
 * `<when>--<project>.<domain>`, and gives each tracked project its label on it.
 * This is the only domain or DNS work Wayback needs from then on: adding a
 * project is covered by the same wildcard. Safe to run again.
 */
export async function setHostDomain(rawDomain: string): Promise<HostDomainResult> {
  const domain = normalizeDomain(rawDomain);
  if (!domain) throw new Error(`"${rawDomain}" is not a domain.`);

  const current = (await getRegistry({ fresh: true })).hostDomain;
  if (current && current.domain !== domain) {
    throw new Error(
      `Wayback already serves hostnames from ${current.domain}. Moving to another domain would break every address in use, and is not supported.`,
    );
  }

  const wildcard = `*.${domain}`;
  const attached = await attachWildcard(wildcard);
  const dns = await ensureWildcardDns(wildcard, attached.zone, current?.dnsRecordId, "Wayback time-travel router");
  const hostDomain: HostDomain = { domain, zone: attached.zone, ...(dns.recordId ? { dnsRecordId: dns.recordId } : {}) };

  let labelled: string[] = [];
  await updateRegistry((registry) => {
    registry.hostDomain = hostDomain;
    labelled = [];
    for (const project of registry.projects) {
      if (project.slug) continue;
      project.slug = slugFor(
        project.name,
        registry.projects.flatMap((p) => (p.slug ? [p.slug] : [])),
      );
      labelled.push(project.slug);
    }
  });

  return {
    hostDomain,
    steps: [
      attached.step,
      dns.step,
      labelled.length > 0
        ? { name: "Projects", status: "done", detail: `Now also at <when>--<project>.${domain}: ${labelled.join(", ")}.` }
        : { name: "Projects", status: "skipped", detail: "Every tracked project already has its address." },
    ],
    manualDns: dns.manualDns,
  };
}

export async function onboardProject(idOrName: string, options: OnboardOptions = {}): Promise<OnboardResult> {
  const steps: Step[] = [];
  const registry = await getRegistry({ fresh: true });
  const apiProject = await getProject(idOrName);

  if (apiProject.id === env.projectId()) {
    throw new Error("Wayback cannot track itself.");
  }

  const existing = findProject(registry, apiProject.id);
  const hostDomain = registry.hostDomain;
  const wantOwn = options.ownDomain === true || existing?.suffix !== undefined || !hostDomain;

  const domains = await listProjectDomains(apiProject.id);
  const production = pickProductionHost(domains);
  if (wantOwn && !production) {
    throw new Error(
      hostDomain
        ? `${apiProject.name} has no custom production domain, so it cannot have hostnames under its own domain.`
        : `${apiProject.name} has no custom production domain. Set up a shared domain with \`pnpm wayback domain <domain>\`, or give the project a domain.`,
    );
  }
  const host = production?.name ?? fallbackHost(domains, apiProject.name);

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

  const slug = hostDomain
    ? (existing?.slug ??
      slugFor(
        apiProject.name,
        registry.projects.flatMap((p) => (p.id !== apiProject.id && p.slug ? [p.slug] : [])),
      ))
    : existing?.slug;
  const suffix = wantOwn && production ? suffixForHost(host) : undefined;

  const project: TrackedProject = {
    id: apiProject.id,
    name: apiProject.name,
    host,
    ...(slug ? { slug } : {}),
    ...(suffix && production ? { suffix, domain: `*.${suffix}`, zone: production.apexName } : {}),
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

  // 2. On the shared domain there is nothing to set up: its wildcard covers every project.
  if (hostDomain && slug) {
    steps.push({
      name: "Address",
      status: existing?.slug ? "skipped" : "done",
      detail: `<when>--${slug}.${hostDomain.domain}, on the shared wildcard. No domain or DNS change needed.`,
    });
  }

  // 3. Hostnames under the project's own domain need a wildcard and a record of their own.
  let manualDns: OnboardResult["manualDns"];
  if (project.domain && project.zone) {
    steps.push((await attachWildcard(project.domain)).step);
    const dns = await ensureWildcardDns(
      project.domain,
      project.zone,
      project.dnsRecordId,
      `Wayback time-travel router for ${apiProject.name}`,
    );
    steps.push(dns.step);
    manualDns = dns.manualDns;
    if (dns.recordId !== project.dnsRecordId) {
      project.dnsRecordId = dns.recordId;
      await upsert(project);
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

  return { project, steps, manualDns, ledger, tails: tailsFor(project, hostDomain?.domain) };
}

/** Saves one project without touching anything else another writer may have changed. */
async function upsert(project: TrackedProject): Promise<void> {
  await updateRegistry((registry) => {
    const index = registry.projects.findIndex((p) => p.id === project.id);
    if (index >= 0) registry.projects[index] = { ...project, allowWrites: registry.projects[index].allowWrites };
    else registry.projects.push({ ...project, allowWrites: false });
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

  // Only a project with hostnames under its own domain has a wildcard of its
  // own. The shared wildcard serves every other project and stays.
  const { domain, zone, dnsRecordId } = project;
  if (domain) {
    await attempt("Wildcard domain", `Removed ${domain} from Wayback.`, () =>
      removeProjectDomain(env.projectId(), domain),
    );
  }
  if (zone && dnsRecordId) {
    await attempt("DNS", `Deleted the CNAME record in ${zone}.`, () => deleteDnsRecord(zone, dnsRecordId));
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
