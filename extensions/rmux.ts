/** Optional Pi 1.10+ extension. Copy just this file to ~/.pi/agent/extensions/.
 * RMUX_PRIVATE=1 omits task titles and dialog text. No network or session files.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Result = "done" | "error" | "interrupted";
type Report = {
    state: "idle" | "working" | "blocked" | Result;
    title?: string;
    message?: string;
    start?: number;
    end?: number;
    id?: string;
};

function line(value?: string): string {
    const first = value?.trim().split(/[\r\n\u2028\u2029]/, 1)[0] ?? "";
    return [...first.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ").trim()].slice(0, 96).join("");
}

type Selection = { provider: string; id: string };

function encode(r: Report, usage?: number | null, model?: Selection): string {
    const fields = ["v1", "app=Pi", `state=${r.state}`, `ts=${Date.now()}`];
    if (r.start) fields.push(`start=${r.start}`);
    if (r.end) fields.push(`end=${r.end}`);
    if (r.id) fields.push(`id=${r.id}`);
    if (r.title) fields.push(`title=${Buffer.from(r.title).toString("base64")}`);
    if (r.message) fields.push(`msg=${Buffer.from(r.message).toString("base64")}`);
    if (usage != null && Number.isFinite(usage)) fields.push(`ctx=${usage.toFixed(1)}`);
    // Never forward the provider configuration, base URL, headers, tokens or account details.
    if (model && /^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(model.provider) &&
        /^[a-z0-9][a-z0-9_.+@:/-]{0,127}$/i.test(model.id) && !model.id.includes("://")) {
        fields.push(`provider=${model.provider}`, `model=${Buffer.from(model.id).toString("base64")}`);
    }
    return fields.join(":");
}

/** Use the current tmux socket and a pane-local option; no passthrough or config changes.
 * Keep report text out of argv. Only protocol tokens and Base64 enter the quoted value.
 */
function writePane(pane: string, value?: string): Promise<void> {
    return new Promise((resolve) => {
        const command = value ? `set-option -p -t ${pane} @rmux_v1 '${value}'` : `set-option -pu -t ${pane} @rmux_v1`;
        const child = execFile("tmux", ["-u", "source-file", "-"], { timeout: 1500 }, () => resolve());
        child.stdin?.on("error", () => {}); // Server gone or tmux unavailable: Rmux falls back to detection.
        child.stdin?.end(command + "\n");
    });
}

export default function rmux(pi: ExtensionAPI) {
    const hidden = process.env.RMUX_PRIVATE === "1";
    const pane = process.env.TMUX && /^%\d+$/.test(process.env.TMUX_PANE ?? "") ? process.env.TMUX_PANE : undefined;
    const tools = new Map<string, { name: string; question?: string }>();
    let pending: { title: string; start: number } | undefined;
    let current: Report = { state: "idle" };
    let dialog: Report | undefined;
    let outcome: Result | undefined;
    let recent: Report[] = [];
    let timer: ReturnType<typeof setInterval> | undefined;
    let writing: Promise<void> | undefined;
    let nextPaneValue: string | undefined;
    let usage: number | null | undefined;
    let selected: Selection | undefined;

    // Parallel tools can update faster than the tmux client starts. Keep one write in flight
    // and the newest snapshot, not a growing queue of obsolete commands.
    async function flush(target: string) {
        while (nextPaneValue !== undefined) {
            const value = nextPaneValue;
            nextPaneValue = undefined;
            await writePane(target, value);
        }
        writing = undefined;
    }

    function publish(ctx?: ExtensionContext) {
        if (!timer) return;
        if (ctx) usage = ctx.getContextUsage()?.percent;
        const report = dialog ?? current;
        const record = encode(report, usage, selected);
        if (pane) {
            // Preserve up to three other outcomes across the phone's polling interval.
            recent = recent.filter(r => Date.now() - r.end! < 40_000);
            nextPaneValue = [record, ...recent.filter(r => r.id !== report.id).slice(-3).map(r => encode(r))].join(";");
            writing ??= flush(pane);
        } else {
            process.stdout.write(`\x1b]7502;rmux;${record}\x1b\\`);
        }
    }

    pi.on("session_start", (_event, ctx) => {
        if (timer || ctx.mode !== "tui" || !process.stdout.isTTY) return;
        selected = ctx.model;
        timer = setInterval(() => publish(), 15_000);
        timer.unref();
        publish(ctx);
    });
    pi.on("model_select", (event, ctx) => {
        selected = event.model;
        publish(ctx);
    });
    pi.on("message_start", (event, ctx) => {
        const msg = event.message;
        if (msg.role !== "assistant" || !msg.provider || !msg.model) return;
        if (selected?.provider === msg.provider && selected.id === msg.model) return;
        selected = { provider: msg.provider, id: msg.model };
        publish(ctx);
    });
    pi.on("input", event => {
        // Capture the unexpanded request, never a prompt template, skill body, or steering message.
        if (!event.streamingBehavior && current.state !== "working") {
            // A different extension may block in its agent_start handler before ours runs.
            pending = { title: !hidden && event.source === "interactive" ? line(event.text) : "", start: Date.now() };
        }
    });
    pi.on("agent_start", (_event, ctx) => {
        // Retries, compaction and queued continuations belong to one user-visible run.
        if (current.state !== "working") {
            current = { state: "working", start: pending?.start ?? Date.now(),
                title: hidden ? "" : pending?.title || line(pi.getSessionName()) };
            pending = undefined;
        }
        outcome = undefined;
        selected = ctx.model;
        publish(ctx);
    });
    pi.on("tool_execution_start", (event, ctx) => {
        if (current.state !== "working") return;
        const question = event.toolName === "ask_user_question" ? event.args?.questions?.[0]?.question : undefined;
        tools.set(event.toolCallId, { name: line(event.toolName),
            question: !hidden && typeof question === "string" ? line(question) : undefined });
        current.message = line(event.toolName);
        publish(ctx);
    });
    pi.on("tool_execution_end", (event, ctx) => {
        if (!tools.delete(event.toolCallId)) return;
        current.message = [...tools.values()].at(-1)?.name;
        publish(ctx);
    });
    pi.on("ui_prompt_start", (event, ctx) => {
        const active = current.state === "working";
        dialog = { state: "blocked", id: randomUUID(), start: active ? current.start : pending?.start ?? Date.now(),
            title: active ? current.title : pending?.title,
            message: hidden ? "" : line(event.title) || [...tools.values()].find(t => t.question)?.question };
        publish(ctx);
    });
    pi.on("ui_prompt_end", (_event, ctx) => {
        dialog = undefined;
        publish(ctx);
    });
    pi.on("message_end", event => {
        if (event.message.role !== "assistant") return;
        const reason = event.message.stopReason;
        outcome = reason === "error" ? "error" : reason === "aborted" || reason === "length" ? "interrupted" : "done";
    });
    pi.on("session_compact_failed", event => { outcome = event.aborted ? "interrupted" : "error"; });
    pi.on("agent_before_settle", event => {
        if (event.outcome === "error") outcome = "error";
        if (event.outcome === "aborted") outcome = "interrupted";
    });
    // agent_end is not final: a failed request can still retry successfully.
    pi.on("agent_settled", (event, ctx) => {
        if (current.state !== "working") return;
        const state = event.aborted ? "interrupted" : outcome ?? "error";
        current = { state, id: randomUUID(), start: current.start, end: Date.now(), title: current.title };
        tools.clear();
        dialog = undefined;
        recent = [...recent.slice(-3), current];
        publish(ctx);
    });
    pi.on("session_shutdown", async () => {
        if (!timer) return;
        clearInterval(timer);
        timer = undefined;
        if (pane) { await writing; await writePane(pane); }
        else process.stdout.write("\x1b]7502;rmux;v1:clear\x1b\\");
        pending = undefined;
        current = { state: "idle" };
        dialog = undefined;
        recent = [];
        selected = undefined;
        tools.clear();
    });
}
