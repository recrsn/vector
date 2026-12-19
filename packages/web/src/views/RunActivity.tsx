import type { ScoutLogEntry } from "@vector/shared";
import { Markdown } from "@vector/ui/components/Markdown.tsx";
import { Spinner } from "@vector/ui/components/ui/spinner";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@vector/ui/components/ui/trace";
import { clockTime } from "@vector/ui/lib/format.ts";
import {
  Activity,
  Bell,
  BookOpen,
  Brain,
  Eye,
  CircleAlert,
  Database,
  FileText,
  Globe,
  type LucideIcon,
  Pencil,
  Search,
  Send,
  Settings2,
  Terminal,
  Wrench,
} from "lucide-react";

interface Tool {
  name: string;
  args: Record<string, unknown>;
  /** The arguments as logged, when they are not JSON (the log clips long ones). */
  raw: string;
}

function parseTool(text: string): Tool {
  const space = text.indexOf(" ");
  const full = space === -1 ? text : text.slice(0, space);
  // mcp__server__tool → tool
  const name = full.startsWith("mcp__") ? full.split("__").slice(2).join("__") : full;
  const raw = space === -1 ? "" : text.slice(space + 1);
  try {
    return { name, args: JSON.parse(raw) as Record<string, unknown>, raw: "" };
  } catch {
    return { name, args: {}, raw };
  }
}

const str = (args: Record<string, unknown>, key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");

/** What a tool call did, in plain words, and its icon. */
function describe({ name, args }: Tool): { title: string; icon: LucideIcon } {
  const quote = (key: string) => (str(args, key) ? `: ${str(args, key)}` : "");
  switch (name) {
    case "Bash":
      return { title: str(args, "description") || `Ran ${str(args, "command")}`, icon: Terminal };
    case "Read":
      return { title: `Read ${str(args, "file_path")}`, icon: FileText };
    case "Write":
    case "Edit":
      return { title: `${name === "Write" ? "Wrote" : "Edited"} ${str(args, "file_path")}`, icon: Pencil };
    case "Grep":
    case "Glob":
      return { title: `Searched for ${str(args, "pattern")}`, icon: Search };
    case "WebFetch":
      return { title: `Opened ${str(args, "url")}`, icon: Globe };
    case "WebSearch":
      return { title: `Searched the web for ${str(args, "query")}`, icon: Globe };
    case "read_notebook":
      return { title: "Read the notebook", icon: BookOpen };
    case "write_notebook":
      return { title: "Updated the notebook", icon: BookOpen };
    case "get_state":
      return { title: "Read its state", icon: Database };
    case "update_state":
      return { title: "Saved its state", icon: Database };
    case "record_alert":
      return { title: `${str(args, "state") === "resolved" ? "Resolved an alert" : "Raised an alert"}${quote("title")}`, icon: Bell };
    case "record_update":
      return { title: `Posted an update${quote("title")}`, icon: Bell };
    case "record_decision":
      return { title: `Asked for a decision${quote("title")}`, icon: Bell };
    case "notify":
      return { title: `Sent a notification${quote("title")}`, icon: Bell };
    case "send_webhook":
      return { title: `Called the ${str(args, "target") || "webhook"} webhook`, icon: Send };
    case "list_items":
    case "get_item":
      return { title: "Looked at Vector items", icon: Search };
    case "list_watches":
      return { title: "Read the watches", icon: Eye };
    case "get_watch":
      return { title: `Read the watch${quote("watch")}`, icon: Eye };
    case "open_watch":
      return { title: `${args.start ? "Started watching" : "Opened a watch on"} ${str(args, "title") || str(args, "key") || "a subject"}`, icon: Eye };
    case "close_watch":
      return { title: `Closed ${str(args, "watch") || "a watch"}${str(args, "verdict") ? ` as ${str(args, "verdict")}` : ""}`, icon: Eye };
    case "add_signal":
      return { title: `Saved the signal${quote("name")}`, icon: Activity };
    case "retire_signal":
      return { title: "Retired a signal", icon: Activity };
    case "record_checks": {
      const n = Array.isArray(args.checks) ? args.checks.length : 0;
      return { title: n ? `Saved ${n} check result${n === 1 ? "" : "s"}` : "Saved check results", icon: Activity };
    }
    case "escalate":
      return { title: "Asked for an analyst run", icon: Activity };
    case "remember":
      return { title: `Saved the memory${quote("key")}`, icon: Brain };
    case "forget":
      return { title: `Deleted the memory${quote("key")}`, icon: Brain };
    case "recall":
      return { title: "Searched its memories", icon: Brain };
    default:
      return { title: name.replaceAll("_", " "), icon: name.startsWith("Todo") ? Settings2 : Wrench };
  }
}

/** A run log line in plain words, for one-line previews. */
export function runLogLine(entry: ScoutLogEntry): string {
  return entry.type === "tool" ? describe(parseTool(entry.text)).title : entry.text;
}

const PRIVATE = new Set(["get_state", "update_state"]);

function ToolEntry({ entry }: { entry: ScoutLogEntry }) {
  const tool = parseTool(entry.text);
  const { title, icon: Icon } = describe(tool);
  // State is the scout's private memory; its lines do not open.
  const detail = PRIVATE.has(tool.name)
    ? ""
    : tool.name === "Bash" && str(tool.args, "command") ? str(tool.args, "command") : tool.raw || JSON.stringify(tool.args, null, 2);
  const line = (
    <TraceLine>
      <TraceIcon>
        <Icon />
      </TraceIcon>
      <TraceTitle className="truncate">{title}</TraceTitle>
      <TraceDescription className="text-xs">{clockTime(entry.at)}</TraceDescription>
    </TraceLine>
  );
  if (!detail || detail === "{}") return <div>{line}</div>;
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <pre className="overflow-x-auto font-mono text-xs whitespace-pre-wrap">{detail}</pre>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/**
 * What a run did, as a trace: each tool call as a line that opens to its
 * exact command or arguments, Claude's notes between them, and errors in
 * red. A live run ends with a working line.
 */
export function RunActivity({
  log,
  active = false,
  hide,
}: {
  log: ScoutLogEntry[];
  active?: boolean;
  /** Text already shown elsewhere, such as the run's summary. */
  hide?: string | null;
}) {
  const entries = log.filter((e) => e.type !== "system" && !(e.type === "text" && hide && e.text.trim() === hide.trim()));
  if (!entries.length && !active) return <p className="text-sm text-muted-foreground">Nothing yet.</p>;
  return (
    <Trace>
      {entries.map((entry, i) =>
        entry.type === "tool" ? (
          <ToolEntry key={i} entry={entry} />
        ) : entry.type === "error" ? (
          <div key={i}>
            <TraceLine status="error">
              <TraceIcon>
                <CircleAlert />
              </TraceIcon>
              <TraceTitle className="whitespace-pre-wrap">{entry.text}</TraceTitle>
            </TraceLine>
          </div>
        ) : (
          <Markdown key={i} source={entry.text} className="text-sm text-ink-soft" />
        ),
      )}
      {active && (
        <div>
          <TraceLine status="running">
            <TraceIcon>
              <Spinner />
            </TraceIcon>
            <TraceTitle>Working</TraceTitle>
          </TraceLine>
        </div>
      )}
    </Trace>
  );
}
