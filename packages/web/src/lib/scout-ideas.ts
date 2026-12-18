import type { ScoutSetupContext } from "@vector/shared";

export interface ScoutIdea {
  /** What the person would say, ready to send. */
  prompt: string;
  /** Why it is offered, such as the tool it uses. Null for general ideas. */
  basis: string | null;
}

/** The last segment of a kube context such as gke_project_region_cluster. */
function clusterName(context: string): string {
  return context.split(/[_/]/).filter(Boolean).at(-1) ?? context;
}

/**
 * Ideas for a first scout, from what this machine can reach. Ideas that use
 * a tool the person has come first; two general ones always follow.
 */
export function scoutIdeas(ctx: ScoutSetupContext | null, limit = 6): ScoutIdea[] {
  const ideas: ScoutIdea[] = [];
  for (const tool of ctx?.tools ?? []) {
    const signedIn = tool.detail?.startsWith("signed in");
    switch (tool.name) {
      case "gh":
        if (signedIn) {
          ideas.push({ prompt: "Tell me when CI fails on the main branch of my repos.", basis: "gh is signed in" });
          ideas.push({ prompt: "Flag pull requests that have waited on my review for more than a day.", basis: "gh is signed in" });
        }
        break;
      case "kubectl": {
        const ctxName = tool.detail?.replace(/^context /, "");
        ideas.push({
          prompt: `Watch ${ctxName ? clusterName(ctxName) : "my Kubernetes cluster"} for pods that crash-loop or keep restarting.`,
          basis: ctxName ? `kubectl uses ${clusterName(ctxName)}` : "kubectl is installed",
        });
        break;
      }
      case "vercel":
        ideas.push({ prompt: "Tell me when a Vercel production deploy fails.", basis: "vercel is installed" });
        break;
      case "gcloud":
        ideas.push({ prompt: "Watch my Cloud Run services for error spikes.", basis: "gcloud is installed" });
        break;
      case "aws":
        ideas.push({ prompt: "Warn me when my AWS spend jumps day over day.", basis: "aws is installed" });
        break;
      case "terraform":
        ideas.push({ prompt: "Check my Terraform stacks for drift every morning.", basis: "terraform is installed" });
        break;
      case "docker":
        ideas.push({ prompt: "Tell me when a Docker container on this machine stops or restarts.", basis: "docker is installed" });
        break;
      case "psql":
        ideas.push({ prompt: "Watch my Postgres database for slow queries and connection spikes.", basis: "psql is installed" });
        break;
    }
  }
  for (const source of ctx?.sources ?? []) {
    ideas.push({ prompt: `Triage new alerts from ${source} and suggest a first step for each.`, basis: `${source} sends alerts to Vector` });
  }
  const general: ScoutIdea[] = [
    { prompt: "Check this machine's disk, memory and load every hour.", basis: null },
    { prompt: "Read the changelogs of my main dependencies each week and tell me what affects us.", basis: null },
  ];
  return [...ideas.slice(0, limit - general.length), ...general];
}
