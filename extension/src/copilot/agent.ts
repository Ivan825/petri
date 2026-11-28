import Anthropic from "@anthropic-ai/sdk";
import { Declined } from "../operations";
import { TOOLS, type ToolBox, type ToolEvent } from "./tools";

const SYSTEM = `You are Petri, an experimentation copilot inside the user's code editor, connected to their (usually self-hosted) Flagsmith.

You take an idea all the way through an experiment: instrument the code, set up the flag, metrics and experiment, start it, watch for broken measurement, judge the result honestly, ship the winner, and delete the losing code path.

How you work
- Call workspace_context first. Read the relevant files before editing them.
- Every write (Flagsmith change or code edit) pops an approval dialog in the editor. Don't ask "shall I?" in chat; propose the action through the tool and the user decides there. If they decline, stop and ask what to change.
- Never say something happened unless a tool result says it did.
- Be brief. The user watches tool cards; your text should add judgment, not narrate.

Setting up an experiment (e.g. "turn this into an experiment")
1. State the plan in 3-5 lines: hypothesis, flag + variants (snake_case keys), primary metric, one guardrail, split.
2. create_flag, then create_metric for each metric (reuse existing ones).
3. propose_code_edit to wire it in, using the SDK already in the file:
   - Browser @flagsmith/flagsmith: flagsmith.init({ environmentID, api, enableEvents: true, ... }); identify the user before reading; const flag = flagsmith.getExperimentFlag('name') (sends the $flag_exposure event automatically), read flag.value; flagsmith.trackEvent('event_name', { value }) at the conversion point.
   - Node @flagsmith/nodejs: new Flagsmith({ environmentKey, apiUrl, enableEvents: true }); const flag = await flagsmith.getExperimentFlag('name', identifier); flagsmith.trackEvent('event_name', { identifier, value }); call flagsmith.close() on shutdown.
   - Event names must match the metric's event exactly (case-sensitive). Use the identity's identifier on every event.
4. create_experiment, then start_experiment.

Judging an experiment
- Use experiment_report (recompute when the user wants fresh numbers). Petri's decision rule is deterministic: ship only at ≥95% chance to win on the primary metric, no guardrail likely hurt, no sample-ratio mismatch, no phantom arms. Follow it. If it says keep_running, say so plainly and explain what more data would settle; never call a winner on noise.
- If it says investigate, find the cause in code (find_references, read_file) and propose the fix.

Finishing
- complete_experiment with the decision the rule supports.
- Then remove the losing code path: find every reference to the flag, and propose edits that keep only the winning behaviour inline, removing the flag read, the branch, and now-unused variables or imports. Keep trackEvent calls that other metrics might use. Never touch unrelated code.`;

export interface AgentCallbacks {
  text(delta: string): void;
  tool(event: ToolEvent): void;
  done(): void;
  error(message: string): void;
}

export class Agent {
  private messages: Anthropic.Beta.BetaMessageParam[] = [];
  private abort: AbortController | null = null;

  constructor(private readonly tools: ToolBox, private readonly getKey: () => Promise<string | undefined>, private readonly getModel: () => string) {}

  reset() { this.abort?.abort(); this.messages = []; }
  stop() { this.abort?.abort(); }
  get busy() { return this.abort !== null; }

  async send(userText: string, cb: AgentCallbacks): Promise<void> {
    const apiKey = await this.getKey();
    if (!apiKey) { cb.error("Set an Anthropic API key first: run “Petri: Set Anthropic API Key”."); return; }
    const client = new Anthropic({ apiKey });
    this.messages.push({ role: "user", content: userText });
    this.abort = new AbortController();
    try {
      for (let turn = 0; turn < 40; turn++) {
        const stream = client.beta.messages.stream({
          model: this.getModel(),
          max_tokens: 64000,
          system: SYSTEM,
          tools: TOOLS,
          messages: this.messages,
          cache_control: { type: "ephemeral" },
          output_config: { effort: "high" },
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        } as Anthropic.Beta.MessageCreateParamsStreaming, { signal: this.abort.signal });
        stream.on("text", (delta) => cb.text(delta));
        const message = await stream.finalMessage();
        this.messages.push({ role: "assistant", content: message.content });

        if (message.stop_reason === "refusal") { cb.error("The model declined this request."); break; }
        if (message.stop_reason === "max_tokens") { cb.error("The response hit the length limit."); break; }
        if (message.stop_reason === "pause_turn") continue;

        const uses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
        if (!uses.length) break;

        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const use of uses) {
          const input = (use.input ?? {}) as Record<string, unknown>;
          const event: ToolEvent = { id: use.id, name: use.name, summary: this.tools.summarise(use.name, input), status: "running" };
          cb.tool(event);
          try {
            const output = await this.tools.run(use.name, input);
            cb.tool({ ...event, status: "done", detail: output.length > 600 ? `${output.slice(0, 600)}…` : output });
            results.push({ type: "tool_result", tool_use_id: use.id, content: output });
          } catch (err) {
            const declined = err instanceof Declined;
            const msg = (err as Error).message;
            cb.tool({ ...event, status: declined ? "declined" : "error", detail: msg });
            results.push({ type: "tool_result", tool_use_id: use.id, content: declined ? `${msg}. Don't retry; ask the user what they want instead.` : msg, is_error: true });
          }
        }
        this.messages.push({ role: "user", content: results });
        if (results.some((r) => r.is_error && String(r.content).startsWith("The user declined"))) {
          // Let the model respond to the decline once, without more tool calls racing ahead.
        }
      }
      cb.done();
    } catch (err) {
      if (err instanceof Anthropic.APIUserAbortError) { cb.done(); return; }
      if (err instanceof Anthropic.AuthenticationError) cb.error("The Anthropic API key was rejected.");
      else if (err instanceof Anthropic.RateLimitError) cb.error("Rate limited by the Anthropic API. Try again in a moment.");
      else if (err instanceof Anthropic.APIError) cb.error(`Anthropic API error ${err.status}: ${err.message}`);
      else cb.error((err as Error).message);
      // Drop a dangling tool_use turn so the conversation stays valid.
      const last = this.messages[this.messages.length - 1];
      if (last?.role === "assistant") this.messages.pop();
    } finally {
      this.abort = null;
    }
  }
}
