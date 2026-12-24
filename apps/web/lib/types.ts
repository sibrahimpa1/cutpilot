import type { Budget, Draft, Job, LogEvent, NodeRun, Project, Proposal, RenderRow } from "@cutpilot/core";
import type { Aspect, Mode } from "@cutpilot/core/edit";

export type AssetView = {
  id: string;
  name: string;
  kind: "video" | "audio" | "image";
  path: string;
  url: string;
  duration: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  transcript: { provider: string; words: number; text: string } | null;
};

export type RenderView = RenderRow & { url: string; thumbUrl: string };

export type ProjectState = {
  project: Project;
  assets: AssetView[];
  runs: Record<Mode, Record<string, NodeRun>>;
  jobs: Job[];
  draft: Draft | null;
  /** Version that already holds the current edit, per format. */
  current: Record<Aspect, string | null>;
  proposals: Proposal[];
  budget: Budget;
  worker: boolean;
  renders: RenderView[];
  events: LogEvent[];
};
