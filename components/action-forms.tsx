"use client";

import { useActionState } from "react";
import {
  addProjectAction,
  refreshProjectAction,
  registerWebhookAction,
  removeProjectAction,
  type ActionState,
} from "@/app/actions";

const buttonBase =
  "text-button-14 inline-flex h-9 items-center rounded-md px-3 transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const primary = `${buttonBase} bg-gray-1000 text-background-100 hover:bg-gray-900`;
const secondary = `${buttonBase} border border-gray-300 bg-background-100 text-gray-1000 hover:bg-gray-100`;
const danger = `${buttonBase} border border-gray-300 bg-background-100 text-red-700 hover:bg-gray-100`;

const STEP_COLOR: Record<string, string> = {
  done: "bg-green-700",
  skipped: "bg-gray-500",
  manual: "bg-amber-700",
  failed: "bg-red-700",
};

function Result({ state }: { state: ActionState }) {
  if (!state) return null;
  return (
    <div className="mt-3 flex flex-col gap-2" role="status">
      <p className={`text-copy-14 ${state.ok ? "text-gray-1000" : "text-red-700"}`}>{state.message}</p>
      {state.steps && state.steps.length > 0 && (
        <ul className="flex flex-col gap-1">
          {state.steps.map((step) => (
            <li key={step.name} className="text-copy-14 flex items-baseline gap-2 text-gray-900">
              <span
                className={`relative top-[-1px] h-2 w-2 shrink-0 rounded-full ${STEP_COLOR[step.status]}`}
                aria-hidden
              />
              <span className="text-gray-1000">{step.name}</span>
              <span>{step.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {state.manualDns && (
        <div className="rounded-md border border-gray-300 p-3">
          <p className="text-copy-14 mb-2 text-gray-900">
            This domain is not on Vercel DNS. Add these records at your DNS provider:
          </p>
          <ul className="flex flex-col gap-1">
            {state.manualDns.map((r, i) => (
              <li key={i} className="text-label-13-mono text-gray-1000">
                {r.type} {r.name} → {r.value}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function AddProjectForm() {
  const [state, action, pending] = useActionState(addProjectAction, null);
  return (
    <form action={action}>
      <div className="flex flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor="project">
          Project name
        </label>
        <input
          id="project"
          name="project"
          required
          placeholder="Vercel project name or ID"
          autoComplete="off"
          spellCheck={false}
          className="text-label-14 h-9 w-full rounded-md border border-gray-300 bg-background-100 px-3 text-gray-1000 outline-none placeholder:text-gray-500 focus:border-gray-500 sm:max-w-xs"
        />
        <button type="submit" disabled={pending} className={primary}>
          {pending ? "Setting up…" : "Track project"}
        </button>
      </div>
      <Result state={state} />
    </form>
  );
}

export function RefreshButton({ project }: { project: string }) {
  const [state, action, pending] = useActionState(refreshProjectAction, null);
  return (
    <form action={action} className="flex items-center gap-3">
      <input type="hidden" name="project" value={project} />
      <button type="submit" disabled={pending} className={secondary}>
        {pending ? "Refreshing…" : "Refresh"}
      </button>
      {state && (
        <span className={`text-copy-14 ${state.ok ? "text-gray-900" : "text-red-700"}`} role="status">
          {state.message}
        </span>
      )}
    </form>
  );
}

export function RemoveButton({ project }: { project: string }) {
  const [state, action, pending] = useActionState(removeProjectAction, null);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        const ok = window.confirm(
          `Stop tracking ${project}? This removes its wildcard domain, DNS record, bypass secret and ledger.`,
        );
        if (!ok) event.preventDefault();
      }}
    >
      <input type="hidden" name="project" value={project} />
      <button type="submit" disabled={pending} className={danger}>
        {pending ? "Removing…" : "Stop tracking"}
      </button>
      <Result state={state} />
    </form>
  );
}

export function RegisterWebhookButton() {
  const [state, action, pending] = useActionState(registerWebhookAction, null);
  return (
    <form action={action} className="flex items-center gap-3">
      <button type="submit" disabled={pending} className={secondary}>
        {pending ? "Registering…" : "Register webhook"}
      </button>
      {state && (
        <span className={`text-copy-14 ${state.ok ? "text-gray-900" : "text-red-700"}`} role="status">
          {state.message}
        </span>
      )}
    </form>
  );
}
