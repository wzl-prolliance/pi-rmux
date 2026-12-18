// Node 22.18+, no Pi install, model credentials, or active terminal required.
import test from "node:test";
import assert from "node:assert/strict";
import rmux from "../extensions/rmux.ts";

// Only exercise the raw transport. Never touch a developer's own tmux server.
delete process.env.TMUX;
delete process.env.TMUX_PANE;
Object.defineProperty(process.stdout, "isTTY", { value: true });

function extension(t, { hidden = false, mode = "tui", model } = {}) {
    process.env.RMUX_PRIVATE = hidden ? "1" : "0";
    const events = new Map();
    const reports = [];
    const original = process.stdout.write.bind(process.stdout);
    t.mock.method(process.stdout, "write", (data, ...args) => {
        const prefix = "\x1b]7502;rmux;v1:";
        if (typeof data !== "string" || !data.startsWith(prefix)) return original(data, ...args);
        assert.ok(data.endsWith("\x1b\\"));
        const body = data.slice(prefix.length, -2);
        if (body === "clear") reports.push(null);
        else {
            const fields = Object.fromEntries(body.split(":").map(f => [f.slice(0, f.indexOf("=")), f.slice(f.indexOf("=") + 1)]));
            assert.ok(body.length + 3 <= 2048);
            for (const key of ["title", "msg", "model"]) if (fields[key]) fields[key] = Buffer.from(fields[key], "base64").toString();
            reports.push(fields);
        }
        return true;
    });
    rmux({ on: (name, handler) => events.set(name, handler), getSessionName: () => "Test session" });
    const ctx = { mode, model, getContextUsage: () => ({ percent: 24.15 }) };
    const emit = (event, data = {}) => events.get(event)?.({ type: event, ...data }, ctx);
    emit("session_start");
    t.after(() => emit("session_shutdown"));
    const start = text => { emit("input", { text, source: "interactive" }); emit("agent_start"); };
    const response = stopReason => emit("message_end", { message: { role: "assistant", stopReason } });
    return { emit, start, response, reports, last: () => reports.at(-1) };
}

test("keep the request and clock across retry; do not notify on agent_end", t => {
    const { emit, start, response, reports, last } = extension(t);
    start("修复打包 🚀\nprivate second line");
    const before = last();
    response("error");
    emit("agent_end");
    emit("input", { source: "interactive", text: "not a new run", streamingBehavior: "steer" });
    emit("agent_start");
    response("stop");
    emit("agent_before_settle", { outcome: "completed" });
    emit("agent_settled", { aborted: false });
    assert.deepEqual(reports.map(r => r.state), ["idle", "working", "working", "done"]);
    assert.equal(last().title, "修复打包 🚀");
    assert.equal(last().start, before.start);
    assert.ok(Number(last().end) >= Number(before.start));
    assert.ok(last().id);
    assert.equal(last().app, "Pi");
});

test("question text, distinct repeated prompts, then resume and interrupt", t => {
    const { emit, start, last } = extension(t);
    start("Review changes");
    const startTime = last().start;
    emit("tool_execution_start", { toolCallId: "q1", toolName: "ask_user_question", args: { questions: [{ question: "继续吗？" }] } });
    emit("ui_prompt_start", { kind: "custom" });
    const first = last();
    assert.equal(first.state, "blocked");
    assert.equal(first.msg, "继续吗？");
    emit("ui_prompt_end");
    assert.equal(last().state, "working");
    emit("ui_prompt_start", { kind: "confirm", title: "确认\nprivate detail" });
    assert.notEqual(last().id, first.id);
    assert.equal(last().msg, "确认");
    emit("ui_prompt_end");
    emit("tool_execution_end", { toolCallId: "q1" });
    emit("agent_settled", { aborted: true });
    assert.equal(last().state, "interrupted");
    assert.equal(last().start, startTime);
});

test("failed run, private mode, command dialog outside a run, clear on shutdown", async t => {
    const { emit, start, response, last, reports } = extension(t, { hidden: true });
    start("private request");
    response("error");
    emit("agent_settled", { aborted: false });
    assert.equal(last().state, "error");
    emit("ui_prompt_start", { title: "private question" });
    assert.equal(last().state, "blocked");
    emit("ui_prompt_end");
    assert.equal(last().state, "error");
    assert.ok(reports.every(r => !r.title && !r.msg));
    await emit("session_shutdown");
    assert.equal(last(), null);
});

test("a prompt from an earlier extension must not reset elapsed time on resume", t => {
    const { emit, last } = extension(t);
    let now = 1_000_000;
    t.mock.method(Date, "now", () => now);
    emit("input", { source: "interactive", text: "Run checks" });
    emit("ui_prompt_start", { kind: "confirm", title: "Proceed?" });
    assert.equal(last().start, "1000000");
    now += 60_000;
    emit("ui_prompt_end");
    emit("agent_start");
    assert.equal(last().start, "1000000");
    assert.equal(last().title, "Run checks");
});

test("model selection updates immediately and an actual assistant provider wins over the configured one", t => {
    const model = { provider: "openai-codex", id: "gpt-5.4", baseUrl: "private-url", headers: { key: "secret" } };
    const { emit, start, last, reports } = extension(t, { model });
    assert.equal(last().provider, "openai-codex");
    assert.equal(last().model, "gpt-5.4");
    start("build");
    const clock = last().start;
    emit("message_start", { message: { role: "assistant", provider: "openrouter", model: "anthropic/claude:fast" } });
    assert.equal(last().provider, "openrouter");
    assert.equal(last().model, "anthropic/claude:fast");
    emit("model_select", { model: { provider: "kimi-coding", id: "kimi-for-coding" } });
    assert.equal(last().model, "kimi-for-coding");
    assert.equal(last().provider, "kimi-coding");
    assert.equal(last().start, clock);
    assert.doesNotMatch(JSON.stringify(reports), /private-url|secret/);
});

test("invalid selectors stay out of the record and don't break task reporting", t => {
    const { emit, last } = extension(t);
    for (const [provider, id] of [["evil'; run", "model"], ["test", "https://private"], ["test", "x".repeat(129)], ["test", "x\ny"]]) {
        emit("model_select", { model: { provider, id } });
        assert.equal(last().provider, undefined);
        assert.equal(last().model, undefined);
        assert.equal(last().state, "idle");
    }
});

test("noninteractive Pi stays silent", t => {
    const { start, response, emit, reports } = extension(t, { mode: "rpc" });
    start("ignored");
    response("stop");
    emit("agent_settled");
    assert.deepEqual(reports, []);
});
