/**
 * The Wayback CLI. Runs the same onboarding code as the web UI, but reaches the
 * Vercel API through your `vercel` CLI login, so it needs no API token.
 *
 *   pnpm wayback init --domain wayback.example.com   one-time project setup
 *   pnpm wayback domain wayback.example.com          serve <when>--<project>.wayback.example.com
 *   pnpm wayback add <project> [<project> ...]       track projects
 *   pnpm wayback add <project> --own-domain          ...and also under the project's own domain
 *   pnpm wayback writes <project> on|off            toggle writes and credentials
 *   pnpm wayback refresh [<project>]                 re-read production history
 *   pnpm wayback remove <project>                    stop tracking, undo setup
 *   pnpm wayback webhook                             register the team webhook
 *   pnpm wayback list                                show tracked projects
 *
 * Run it from the repo after `vercel link` and `vercel env pull .env.local`.
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { intervals } from "../lib/ledger";
import { tailsFor } from "../lib/address";
import { ensureWebhook, offboardProject, onboardProject, setHostDomain, type ManualRecord, type Step } from "../lib/onboard";
import { findProject, getLedger, getRegistry, updateRegistry } from "../lib/store";
import { refreshAll, refreshProject } from "../lib/sync";
import {
  addProjectDomain,
  createBypassSecret,
  listBypassSecrets,
  requireTeamLogin,
  setTransport,
  upsertEnvVar,
  VercelApiError,
  type Transport,
} from "../lib/vercel";

// ----------------------------------------------------------------- set-up

if (!existsSync(".vercel/project.json")) {
  fail("No .vercel/project.json here. Run `vercel link` in the Wayback repo first.");
}
const link = JSON.parse(readFileSync(".vercel/project.json", "utf8")) as {
  projectId: string;
  orgId: string;
};
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
process.env.WAYBACK_TEAM_ID ??= link.orgId;
process.env.WAYBACK_PROJECT_ID ??= link.projectId;

if (!process.env.BLOB_READ_WRITE_TOKEN) {
  fail("BLOB_READ_WRITE_TOKEN is missing. Run `vercel env pull .env.local` after creating the Blob store.");
}

/** Sends API requests through `vercel api`, which uses the CLI's own login. */
const cliTransport: Transport = ({ method, path, body }) =>
  new Promise((resolve, reject) => {
    const args = ["api", path, "-X", method, "--raw", "--scope", link.orgId];
    if (body !== undefined) args.push("--input", "-");
    if (method === "DELETE") args.push("--dangerously-skip-permissions");
    const child = execFile("vercel", args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) {
        let json: unknown;
        try {
          json = stdout.trim() ? JSON.parse(stdout) : undefined;
        } catch {
          json = undefined;
        }
        resolve({ status: 200, json });
        return;
      }
      // The CLI reports failures as `Error: <message> (<status>)`.
      const match = /Error:\s*([\s\S]*?)\s*\((\d{3})\)\s*$/m.exec(stderr);
      if (match) resolve({ status: Number(match[2]), json: undefined, message: match[1] });
      else reject(new Error(stderr.trim() || error.message));
    });
    if (body !== undefined) child.stdin?.end(JSON.stringify(body));
  });
setTransport(cliTransport);

// --------------------------------------------------------------- commands

function fail(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}

const MARK: Record<Step["status"], string> = { done: "✓", skipped: "·", manual: "!", failed: "✗" };

function printSteps(steps: Step[]) {
  for (const step of steps) console.log(`  ${MARK[step.status]} ${step.name}: ${step.detail}`);
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

async function init(args: string[]) {
  const domain = flag(args, "domain");
  const projectId = link.projectId;
  const steps: Step[] = [];

  await requireTeamLogin(projectId);
  steps.push({ name: "Access", status: "done", detail: "Vercel Authentication required on every deployment and domain." });

  // Wayback's own bypass secret lets the webhook and scripts reach the protected project.
  const existing = await listBypassSecrets(projectId);
  if (existing.length > 0) {
    steps.push({ name: "Own bypass secret", status: "skipped", detail: "Already present." });
  } else {
    await createBypassSecret(projectId, "Wayback webhook and automation");
    steps.push({ name: "Own bypass secret", status: "done", detail: "Created. It reaches deployments as VERCEL_AUTOMATION_BYPASS_SECRET." });
  }

  const variables: { key: string; value: string; type: "plain" | "encrypted" }[] = [
    { key: "WAYBACK_TEAM_ID", value: link.orgId, type: "plain" },
    { key: "WAYBACK_PROJECT_ID", value: projectId, type: "plain" },
  ];
  if (domain) variables.push({ key: "WAYBACK_UI_ORIGIN", value: `https://${domain}`, type: "plain" });
  if (!process.env.CRON_SECRET) {
    variables.push({ key: "CRON_SECRET", value: randomBytes(24).toString("hex"), type: "encrypted" });
  }
  for (const variable of variables) {
    await upsertEnvVar(projectId, { ...variable, target: ["production", "preview"] });
  }
  steps.push({ name: "Environment", status: "done", detail: `Set ${variables.map((v) => v.key).join(", ")}.` });

  if (domain) {
    try {
      await addProjectDomain(projectId, domain);
      steps.push({ name: "UI domain", status: "done", detail: `Added ${domain}.` });
    } catch (error) {
      if (error instanceof VercelApiError && /already/i.test(`${error.code} ${error.message}`)) {
        steps.push({ name: "UI domain", status: "skipped", detail: `${domain} is already attached.` });
      } else {
        throw error;
      }
    }
  }

  printSteps(steps);
  console.log("\nDeploy to production for these to take effect: vercel deploy --prod");
}

function printManualDns(records: ManualRecord[] | undefined) {
  if (!records) return;
  console.log("  Add these DNS records at your provider:");
  for (const r of records) console.log(`    ${r.type}  ${r.name}  →  ${r.value}`);
}

/** Sets the one domain every project's dated hostnames are served from. */
async function domain(args: string[]) {
  const [name] = args.filter((arg) => !arg.startsWith("--"));
  if (!name) fail("Usage: pnpm wayback domain <domain>");
  const result = await setHostDomain(name);
  printSteps(result.steps);
  printManualDns(result.manualDns);
  console.log(`  → https://latest--<project>.${result.hostDomain.domain}/`);
}

async function add(args: string[]) {
  const ownDomain = args.includes("--own-domain");
  const names = args.filter((arg) => !arg.startsWith("--"));
  if (names.length === 0) fail("Usage: pnpm wayback add <project> [<project> ...] [--own-domain]");
  for (const name of names) {
    console.log(`\n${name}`);
    try {
      const result = await onboardProject(name, { ownDomain });
      printSteps(result.steps);
      printManualDns(result.manualDns);
      for (const tail of result.tails) console.log(`  → https://latest${tail}/`);
    } catch (error) {
      console.log(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
}

async function writes(args: string[]) {
  const [name, mode] = args;
  if (args.length !== 2 || (mode !== "on" && mode !== "off")) {
    fail("Usage: pnpm wayback writes <project> on|off");
  }
  await updateRegistry((registry) => {
    const project = findProject(registry, name);
    if (!project) throw new Error(`${name} is not tracked.`);
    project.allowWrites = mode === "on";
  });
  console.log(`${name}: forwarding writes, cookies and Authorization is ${mode}.`);
}

async function refresh(names: string[]) {
  if (names.length === 0) {
    for (const r of await refreshAll()) console.log(JSON.stringify(r));
    return;
  }
  const registry = await getRegistry({ fresh: true });
  for (const name of names) {
    const project = findProject(registry, name);
    if (!project) fail(`${name} is not tracked.`);
    console.log(JSON.stringify(await refreshProject(project)));
  }
}

async function remove(names: string[]) {
  if (names.length !== 1) fail("Usage: pnpm wayback remove <project>");
  printSteps(await offboardProject(names[0]));
}

async function webhook(args: string[]) {
  const registry = await getRegistry({ fresh: true });
  const origin = flag(args, "origin") ?? process.env.WAYBACK_UI_ORIGIN;
  if (!origin) fail("Pass --origin https://<wayback ui domain>.");
  if (!registry.webhook) {
    // The webhook URL needs Wayback's own bypass secret, because the project is team-only.
    const [secret] = await listBypassSecrets(link.projectId);
    if (!secret) fail("Wayback has no bypass secret of its own. Run `pnpm wayback init` first.");
    process.env.VERCEL_AUTOMATION_BYPASS_SECRET = secret;
  }
  printSteps([await ensureWebhook(origin.replace(/\/$/, ""))]);
}

async function list() {
  const registry = await getRegistry({ fresh: true });
  if (registry.projects.length === 0) console.log("No projects tracked.");
  for (const project of registry.projects) {
    const history = intervals(await getLedger(project.id, { fresh: true }));
    const gone = history.filter((it) => it.dep.deletedAt !== undefined).length;
    const tails = tailsFor(project, registry.hostDomain?.domain);
    const where = tails.length > 0 ? tails.map((tail) => `<when>${tail}`).join("  ") : "(no address yet)";
    console.log(`${project.name}  ${where}  ${history.length} changes, ${gone} deleted, writes ${project.allowWrites ? "on" : "off"}`);
  }
  console.log(registry.hostDomain ? `shared domain ${registry.hostDomain.domain}` : "no shared domain set");
  console.log(registry.webhook ? `webhook ${registry.webhook.id}` : "no webhook registered");
}

const [command, ...rest] = process.argv.slice(2);
const commands: Record<string, (args: string[]) => Promise<void>> = { init, domain, add, writes, refresh, remove, webhook, list };
const run = commands[command ?? ""];
if (!run) {
  fail(`Usage: pnpm wayback <${Object.keys(commands).join("|")}>`);
}
run(rest).catch((error) => fail(error instanceof Error ? error.message : String(error)));
