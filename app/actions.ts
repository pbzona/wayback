"use server";

import { refresh } from "next/cache";
import { assertAdmin } from "@/lib/admin";
import { env } from "@/lib/config";
import { ensureWebhook, offboardProject, onboardProject, type Step } from "@/lib/onboard";
import { findProject, getRegistry } from "@/lib/store";
import { refreshProject } from "@/lib/sync";

export type ActionState = {
  ok: boolean;
  message: string;
  steps?: Step[];
  manualDns?: { type: string; name: string; value: string }[];
} | null;

function failure(error: unknown): ActionState {
  return { ok: false, message: error instanceof Error ? error.message : String(error) };
}

export async function addProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    assertAdmin();
    const name = String(formData.get("project") ?? "").trim();
    if (!name) return { ok: false, message: "Enter a project name." };
    const result = await onboardProject(name);
    refresh();
    return {
      ok: !result.steps.some((s) => s.status === "failed"),
      message: result.tails[0]
        ? `${result.project.name} is tracked at <when>${result.tails[0]}.`
        : `${result.project.name} is tracked.`,
      steps: result.steps,
      manualDns: result.manualDns,
    };
  } catch (error) {
    return failure(error);
  }
}

export async function refreshProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    assertAdmin();
    const registry = await getRegistry({ fresh: true });
    const project = findProject(registry, String(formData.get("project") ?? ""));
    if (!project) return { ok: false, message: "That project is not tracked." };
    const result = await refreshProject(project);
    refresh();
    return {
      ok: true,
      message: result.changed
        ? `Updated: ${result.events} production changes, ${result.deleted} deleted.`
        : "Already up to date.",
    };
  } catch (error) {
    return failure(error);
  }
}

export async function removeProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  try {
    assertAdmin();
    const steps = await offboardProject(String(formData.get("project") ?? ""));
    refresh();
    return { ok: !steps.some((s) => s.status === "failed"), message: "Removed.", steps };
  } catch (error) {
    return failure(error);
  }
}

export async function registerWebhookAction(): Promise<ActionState> {
  try {
    assertAdmin();
    const origin = env.uiOrigin();
    if (!origin) return { ok: false, message: "WAYBACK_UI_ORIGIN is not set." };
    const step = await ensureWebhook(origin);
    refresh();
    return { ok: true, message: step.detail, steps: [step] };
  } catch (error) {
    return failure(error);
  }
}
