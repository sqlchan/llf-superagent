import "./intake-YF2pLkKs.js";
import { _ as Tally, n as Health, r as SourceContext, t as SourceKind } from "./kind-DUt5M2I_.js";
import { Context } from "@deepseek-ai/cordis";
import { z } from "zod";
//#region src/sources/gitlab-trigger.d.ts
declare const MergeRequestSchema: z.ZodObject<{
  id: z.ZodNumber;
  iid: z.ZodNumber;
  project_id: z.ZodOptional<z.ZodNumber>;
  title: z.ZodString;
  description: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  state: z.ZodString;
  author: z.ZodObject<{
    id: z.ZodOptional<z.ZodNumber>;
    username: z.ZodString;
    name: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    bot: z.ZodOptional<z.ZodBoolean>;
    user_type: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  }, z.core.$loose>;
  created_at: z.ZodString;
  updated_at: z.ZodString;
  web_url: z.ZodString;
  source_branch: z.ZodString;
  target_branch: z.ZodOptional<z.ZodString>;
  source_project_id: z.ZodOptional<z.ZodNumber>;
  sha: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  merged_at: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  closed_at: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  head_pipeline: z.ZodOptional<z.ZodNullable<z.ZodObject<{
    id: z.ZodNumber;
    sha: z.ZodString;
    ref: z.ZodString;
    status: z.ZodString;
    web_url: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    created_at: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    updated_at: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  }, z.core.$loose>>>;
}, z.core.$loose>;
type GitLabMergeRequest = z.infer<typeof MergeRequestSchema>;
//#endregion
//#region src/sources/gitlab.d.ts
declare const GitLabConfigSchema: z.ZodObject<{
  host: z.ZodDefault<z.ZodString>;
  project: z.ZodDefault<z.ZodString>;
  cli: z.ZodDefault<z.ZodString>;
  branch: z.ZodDefault<z.ZodString>;
  projects: z.ZodDefault<z.ZodArray<z.ZodObject<{
    id: z.ZodDefault<z.ZodString>;
    host: z.ZodDefault<z.ZodString>;
    project: z.ZodDefault<z.ZodString>;
    branch: z.ZodDefault<z.ZodString>;
  }, z.core.$strict>>>;
  pollSeconds: z.ZodDefault<z.ZodNumber>;
  failuresBeforeError: z.ZodDefault<z.ZodNumber>;
  observeIssues: z.ZodDefault<z.ZodBoolean>;
  observeMergeRequests: z.ZodDefault<z.ZodBoolean>;
  observeComments: z.ZodDefault<z.ZodBoolean>;
  observeCi: z.ZodDefault<z.ZodBoolean>;
}, z.core.$strict>;
type GitLabConfig = z.infer<typeof GitLabConfigSchema>;
declare const gitlabKind: SourceKind<GitLabConfig>;
declare const name = "llf-superagent-gitlab";
declare const inject: string[];
declare function apply(ctx: Context): void;
/** Returns an error health once `failures` consecutive polls fail; a single transient failure stays quiet. */
declare function pollFailure(failures: number, threshold: number, error: unknown): Health | undefined;
interface Round {
  started: string;
  signal?: AbortSignal | undefined;
  tally: Tally;
  failures: string[];
  mrs: Map<string, Promise<GitLabMergeRequest>>;
  readThreads: Set<string>;
}
/** One polling round: repository-wide issue/MR/comment observation, branch CI, tracked merge requests, then subscribed threads. */
declare function pollRound(ctx: SourceContext, signal?: AbortSignal): Promise<void>;
/** Polls the merge requests open tickets follow, reconciling each state with the Engine. */
declare function pollTicketMrs(ctx: SourceContext, signal?: AbortSignal, round?: Round): Promise<void>;
/** Polls subscribed issue and merge request Threads not already read in this round; branch CI Threads carry their own Triggers. */
declare function pollThreads(ctx: SourceContext, signal?: AbortSignal, round?: Round): Promise<void>;
//#endregion
export { GitLabConfig, apply, gitlabKind, inject, name, pollFailure, pollRound, pollThreads, pollTicketMrs };