/** Maps Vercel API deployments to the reduced shape the ledger stores. Pure. */

import { deploymentKey, type SnapshotDeployment } from "./ledger";
import type { ApiDeployment } from "./vercel";

function repoUrlFromMeta(meta: Record<string, string>): string | undefined {
  if (meta.githubOrg && meta.githubRepo) {
    return `https://github.com/${meta.githubOrg}/${meta.githubRepo}`;
  }
  if (meta.gitlabProjectPath) return `https://gitlab.com/${meta.gitlabProjectPath}`;
  if (meta.bitbucketRepoOwner && meta.bitbucketRepoSlug) {
    return `https://bitbucket.org/${meta.bitbucketRepoOwner}/${meta.bitbucketRepoSlug}`;
  }
  return undefined;
}

/**
 * Returns null for deployments that never became ready, since they could never
 * have served production.
 */
export function toSnapshotDeployment(
  d: ApiDeployment,
  projectName: string,
): SnapshotDeployment | null {
  const state = d.state ?? d.readyState;
  if (state !== "READY") return null;

  const meta = d.meta ?? {};
  const message = (meta.githubCommitMessage ?? meta.gitlabCommitMessage ?? meta.bitbucketCommitMessage)
    ?.split("\n")[0]
    .slice(0, 140);

  // `aliasAssigned` is the time the production alias was given to this deployment.
  let liveAt: number | null = null;
  if (typeof d.aliasAssigned === "number") liveAt = d.aliasAssigned;
  else if (d.aliasAssigned === true) liveAt = d.ready ?? d.created;

  const out: SnapshotDeployment = {
    id: d.uid,
    url: d.url,
    key: deploymentKey(d.uid, d.url, projectName),
    created: d.created,
    liveAt,
    deleted: Boolean(d.deleted) || Boolean(d.softDeletedByRetention),
  };
  const sha = meta.githubCommitSha ?? meta.gitlabCommitSha ?? meta.bitbucketCommitSha;
  const author =
    meta.githubCommitAuthorLogin ?? meta.githubCommitAuthorName ?? meta.gitlabCommitAuthorLogin ?? d.creator?.username;
  const ref = meta.githubCommitRef ?? meta.gitlabCommitRef ?? meta.bitbucketCommitRef;
  const repoUrl = repoUrlFromMeta(meta);
  if (sha) out.sha = sha;
  if (message) out.message = message;
  if (author) out.author = author;
  if (ref) out.ref = ref;
  if (repoUrl) out.repoUrl = repoUrl;
  if (typeof d.expiration === "number") out.expiration = d.expiration;
  return out;
}
