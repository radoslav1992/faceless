import { describe, expect, it, vi } from "vitest";
import worker from "../server/index";
import { agentTools, DEFAULT_AGENT_MODEL, resetAgentStream, setAgentWaiting } from "../server/agent";
import { AGENT_DAILY_FREE, AGENT_OPEN } from "../shared/agent";
import { seal } from "../server/crypto";
import { defaultSeriesSettings } from "../shared/series";
import { narrationCurrent, spokenSeconds, storySpec, type StorySpec } from "../shared/formats";
import { narrationKey, narrationVoice, voicedScript } from "../shared/story";
import { CLIP_CREDITS, presenterCredits, videoCredits } from "../shared/credits";
import { call, signedIn, subscribe, testEnv } from "./helpers";

// The assistant (server/agent.ts): a scripted model stands in for Claude. Each answer is what the model would send
// back (words, tool calls, a thinking block); the test reads what the server asked it and what the chat shows.

const lines = ["A small octopus found a jar on the reef.", "It squeezed inside and looked out at the fish.", "By night it had made the jar its home."];
const written = JSON.stringify({
  title: "The octopus and the jar", topic: "an octopus", caption: "A home on the reef.", hashtags: ["ocean"], headline: "The octopus and the jar", subject: "", look: "Clear blue water.",
  places: [], music: "", scenes: lines.map((text, n) => ({ text, picture: `Wide shot of a reef with a small orange octopus, moment ${n + 1}`, keys: [], tone: "", place: "" })),
});
const thinking = (n: number) => ({ type: "thinking", thinking: "", signature: `sig-${n}` });
const say = (text: string) => ({ content: [{ type: "text", text }], stop_reason: "end_turn" });
const use = (n: number, name: string, input: unknown, text = "") => ({
  content: [thinking(n), ...(text ? [{ type: "text", text }] : []), { type: "tool_use", id: `call-${n}`, name, input }], stop_reason: "tool_use",
});

/** An answer as Anthropic streams it: blocks that start, grow by deltas and stop, cut into pieces that end mid-line. */
function streamed(answer: { content: any[]; stop_reason: string }) {
  const events: object[] = [{ type: "message_start", message: { role: "assistant", content: [] } }];
  answer.content.forEach((b, index) => {
    const half = (s: string) => [s.slice(0, Math.ceil(s.length / 2)), s.slice(Math.ceil(s.length / 2))].filter(Boolean);
    if (b.type === "text") {
      events.push({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
      for (const text of half(b.text)) events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text } });
    } else if (b.type === "tool_use") {
      events.push({ type: "content_block_start", index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      for (const partial_json of half(JSON.stringify(b.input))) events.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
    } else {
      events.push({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } });
      events.push({ type: "content_block_delta", index, delta: { type: "signature_delta", signature: b.signature } });
    }
    events.push({ type: "content_block_stop", index });
  });
  events.push({ type: "message_delta", delta: { stop_reason: answer.stop_reason } }, { type: "message_stop" });
  const text = events.map((e: any) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (let at = 0; at < bytes.length; at += 97) c.enqueue(bytes.slice(at, at + 97));
      c.close();
    },
  });
}

async function setup(overrides: Record<string, unknown> = {}) {
  resetAgentStream();
  const { env, sqlite } = testEnv({ MEDIA_ENABLED: "true", FAL_KEY: "fal", ELEVENLABS_API_KEY: "el", ...overrides });
  const user = signedIn(sqlite);
  subscribe(sqlite, user.id, "starter");
  await call(worker, env, "GET", "/api/auth/me", undefined, user.cookie);
  /** What the model answers, in order (a function reads the request it answers), and what it was asked. */
  const script: (object | null | ((request: any) => object))[] = [];
  const asked: any[] = [];
  /** A model that is down is down for the same request asked whole, too. */
  let down = "";
  env.AI.run = async (model: string, request: any) => {
    if (model !== DEFAULT_AGENT_MODEL) return { status: "completed", output_text: written };
    if (!request.stream && down === JSON.stringify(request.messages)) throw new Error("Model down");
    asked.push(structuredClone(request));
    const next = script.shift();
    if (next === undefined) throw new Error("The model was asked more often than the test expects");
    if (next === null) { down = JSON.stringify(request.messages); throw new Error("Model down"); }
    const answer: any = typeof next === "function" ? next(request) : next;
    // Asked for a stream, the model streams (an answer that is a stream already is given as it is).
    return request.stream && Array.isArray(answer?.content) ? streamed(answer) : answer;
  };
  const admin = () => sqlite.prepare("UPDATE users SET email='admin@example.com' WHERE id=?").run(user.id);
  /** A turn's events (server-sent: one JSON object per `data:` line). */
  const events = (r: { data: any }) => String(r.data).split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)));
  const send = async (chat: string, text: string, cookie = user.cookie, zone?: string, attachments?: string[]) =>
    events(await call(worker, env, "POST", `/api/agent/chats/${chat}/messages`, { text, ...(zone && { zone }), ...(attachments && { attachments }) }, cookie));
  const decide = async (chat: string, id: string, decision: "confirm" | "decline", zone?: string) => events(await call(worker, env, "POST", `/api/agent/chats/${chat}/actions`, { id, decision, ...(zone && { zone }) }, user.cookie));
  const newChat = async () => (await call(worker, env, "POST", "/api/agent/chats", {}, user.cookie)).data.id as string;
  return { env, sqlite, user, script, asked, admin, send, decide, newChat };
}
const done = (events: any[]) => events.find((e) => e.event === "done");
const results = (request: any) => request.messages.at(-1).content.filter((b: any) => b.type === "tool_result");

describe("the assistant", () => {
  it("is everyone's, with a few messages a day on the free plan and many on a paid one", async () => {
    const { env, sqlite, user, script, send, newChat } = await setup();
    expect(AGENT_OPEN).toBe(true);
    // An ordinary account on a paid plan: no administrator needed, and more than the free plan's messages in a day.
    expect((await call(worker, env, "GET", "/api/agent", undefined, user.cookie)).data).toEqual({ chats: [] });
    const paid = await newChat();
    for (let n = 0; n < AGENT_DAILY_FREE + 1; n++) script.push(say("Yes."));
    for (let n = 0; n < AGENT_DAILY_FREE + 1; n++) expect((await send(paid, `Question ${n}`)).find((e) => e.event === "text").text).toBe("Yes.");
    // A free account has the assistant too, for a few messages a day: every one is a paid call to the model.
    const free = signedIn(sqlite, "free@example.com");
    const chat = (await call(worker, env, "POST", "/api/agent/chats", {}, free.cookie)).data.id as string;
    for (let n = 0; n < AGENT_DAILY_FREE; n++) script.push(say("Sure."));
    for (let n = 0; n < AGENT_DAILY_FREE; n++) expect((await send(chat, `Idea ${n}`, free.cookie)).find((e) => e.event === "text").text).toBe("Sure.");
    const over = await call(worker, env, "POST", `/api/agent/chats/${chat}/messages`, { text: "One more" }, free.cookie);
    expect([over.status, over.data.error]).toEqual([429, `The free plan has ${AGENT_DAILY_FREE} assistant messages a day. Upgrade for more, or come back tomorrow.`]);
    // Nothing was asked of the model for the message that was not taken.
    expect(script).toHaveLength(0);
  });

  it("drafts a video, shows media, and makes the video only when the owner confirms what it costs", async () => {
    const { env, sqlite, user, script, asked, admin, send, decide, newChat } = await setup();
    admin();
    // The voices have samples to play.
    sqlite.prepare("UPDATE voices SET preview_key='voices/samples/' || id || '.mp3'").run();
    const chat = await newChat();
    script.push(
      use(1, "write_draft", { type: "story", prompt: "An octopus that moves into a jar", seconds: 15 }, "I'll draft it."),
      use(2, "list_voices", {}),
      (request: any) => {
        const voices = JSON.parse(results(request)[0].content).voices;
        return use(3, "show_media", { items: [{ source: "voice", id: voices[0].id, note: "Warm and calm" }, { source: "library", id: "nothing-here" }] });
      },
      (request: any) => {
        const draft = JSON.parse(request.messages.find((m: any) => m.role === "user" && m.content[0]?.tool_use_id === "call-1").content[0].content).draft;
        return use(4, "make_video", { draft }, "Here it is. Making it now.");
      },
    );
    const first = await send(chat, "Make a short video about an octopus that moves into a jar");
    expect(first.filter((e) => e.event === "step").map((e) => [e.tool, e.state])).toEqual([
      ["write_draft", "start"], ["write_draft", "done"], ["list_voices", "start"], ["list_voices", "done"], ["show_media", "start"], ["show_media", "done"],
    ]);
    // The model is Claude, asked in the Messages shape with the tools and the instructions; every answer of this turn
    // goes back whole (its thinking with it), and what the owner typed is the first message.
    expect(asked).toHaveLength(4);
    expect(asked[0]).toMatchObject({ max_tokens: 8000, output_config: { effort: "low" }, messages: [{ role: "user", content: [{ type: "text", text: "Make a short video about an octopus that moves into a jar" }] }] });
    expect(asked[0].system).toContain("Tools that spend credits");
    expect(asked[0].tools.map((t: any) => t.name)).toEqual(agentTools().map((t) => t.name));
    expect(asked[0].tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(["write_draft", "edit_draft", "make_video", "show_media", "search_library", "find_clips", "make_clip", "load_skill"]));
    expect(asked[0].tools.map((t: any) => t.name)).not.toContain("create_video");
    expect(asked[1].messages[1].content[0]).toEqual(thinking(1));
    expect(asked[3].messages.filter((m: any) => m.role === "assistant").map((m: any) => m.content[0])).toEqual([thinking(1), thinking(2), thinking(3)]);
    // The draft is the writer's, kept for the chat: its card shows the scenes and what making it costs.
    const cards = first.filter((e) => e.event === "card").map((e) => e.card);
    expect(cards.map((c) => c.type)).toEqual(["draft", "media"]);
    expect(cards[0]).toMatchObject({ title: "The octopus and the jar", template: "story", credits: 1, scenes: lines.map((text) => ({ text })) });
    // The voice is shown to be played; what isn't there is told to the model, not shown.
    expect(cards[1].items).toHaveLength(1);
    expect(cards[1].items[0]).toMatchObject({ source: "voice", show: "audio", kind: "voice", note: "Warm and calm" });
    expect(cards[1].items[0].url).toMatch(/^\/api\/public\/voices\//);
    expect(JSON.parse(results(asked[3])[0].content).notFound).toEqual(["nothing-here"]);
    // Making it spends: nothing is made, the chat shows the cost and waits.
    const action = first.find((e) => e.event === "action").action;
    expect(action).toMatchObject({ id: "call-4", tool: "make_video", summary: "The octopus and the jar", credits: 1, status: "pending" });
    expect(done(first).waiting).toBe(true);
    expect(done(first).title).toBe("Make a short video about an octopus that moves into a jar");
    expect(env.CONTENT.created).toHaveLength(0);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM videos").get() as any).n).toBe(0);
    // The chat as it is read again: the owner's words, then the model's messages with their steps and cards.
    const read = (await call(worker, env, "GET", `/api/agent/chats/${chat}`, undefined, user.cookie)).data;
    expect(read.waiting).toBe(true);
    expect(read.items.map((i: any) => [i.kind, i.text, i.steps?.map((s: any) => s.tool), i.cards?.map((c: any) => c.type), i.actions?.map((a: any) => a.status)])).toEqual([
      ["user", "Make a short video about an octopus that moves into a jar", undefined, undefined, undefined],
      ["assistant", "I'll draft it.", ["write_draft"], ["draft"], []],
      ["assistant", "", ["list_voices"], [], []],
      ["assistant", "", ["show_media"], ["media"], []],
      ["assistant", "Here it is. Making it now.", [], [], ["pending"]],
    ]);
    // Nothing of the model's thinking is stored.
    expect(JSON.stringify(sqlite.prepare("SELECT content FROM agent_messages").all())).not.toContain("sig-");
    // Confirmed: the video is made as Create makes it, and the model reads that it was.
    script.push(say("It's being made. It will show here in a few minutes."));
    const confirmed = await decide(chat, "call-4", "confirm");
    expect(env.CONTENT.created).toHaveLength(1);
    const video = sqlite.prepare("SELECT id,title FROM videos").get() as any;
    expect(video.title).toBe("The octopus and the jar");
    expect(confirmed.filter((e) => e.event === "text").map((e) => e.text)).toEqual(["It's being made. It will show here in a few minutes."]);
    expect(done(confirmed).waiting).toBe(false);
    expect(done(confirmed).items.at(-2)).toMatchObject({ actions: [{ status: "confirmed" }], cards: [{ type: "video", id: video.id }], steps: [{ tool: "make_video", ok: true }] });
    expect(JSON.parse(results(asked[4])[0].content)).toMatchObject({ video: video.id, credits: 1, status: "queued" });
    // A turn that starts from the stored chat carries no thinking: only words, calls and results.
    expect(JSON.stringify(asked[4].messages)).not.toContain("sig-");
    // The same draft is one video, however often it is asked for: the second call answers with it, unasked.
    script.push((request: any) => use(6, "make_video", { draft: JSON.parse(results(request)[0]?.content ?? "{}").draft ?? (sqlite.prepare("SELECT id FROM agent_drafts").get() as any).id }), say("Already made."));
    const again = await send(chat, "Make it again");
    expect(again.find((e) => e.event === "action")).toBeUndefined();
    expect(JSON.parse(results(asked.at(-1))[0].content)).toMatchObject({ video: video.id });
    expect(env.CONTENT.created).toHaveLength(1);
    // The draft opens in the editor.
    const draftId = (sqlite.prepare("SELECT id FROM agent_drafts").get() as any).id;
    expect((await call(worker, env, "GET", `/api/agent/drafts/${draftId}`, undefined, user.cookie)).data).toMatchObject({ template: "story", videoId: video.id, spec: { title: "The octopus and the jar" } });
  });

  it("makes nothing when the owner declines, or says something else instead", async () => {
    const { env, script, asked, admin, send, decide, newChat } = await setup();
    admin();
    const chat = await newChat();
    const draftOf = (request: any) => JSON.parse(request.messages.find((m: any) => m.role === "user" && m.content[0]?.tool_use_id === "call-1").content[0].content).draft;
    script.push(use(1, "write_draft", { prompt: "An octopus", seconds: 15 }), (r: any) => use(2, "make_video", { draft: draftOf(r) }));
    expect(done(await send(chat, "A video about an octopus")).waiting).toBe(true);
    script.push(say("No problem. What should I change?"));
    const declined = await decide(chat, "call-2", "decline");
    expect(results(asked.at(-1))[0]).toMatchObject({ tool_use_id: "call-2", is_error: true, content: "The owner declined this. Nothing was made, spent or posted." });
    expect(done(declined).waiting).toBe(false);
    expect(done(declined).items.at(-2).actions[0].status).toBe("declined");
    // There is nothing to confirm twice.
    expect(done(await decide(chat, "call-2", "confirm"))).toBeDefined();
    expect(env.CONTENT.created).toHaveLength(0);
    // Asked again, and answered with words instead of the button: the call is closed as not confirmed, with the words.
    script.push((r: any) => use(3, "make_video", { draft: draftOf(r) }));
    expect(done(await send(chat, "Okay, make it")).waiting).toBe(true);
    script.push(say("Sure, shorter."));
    const instead = await send(chat, "Wait, make it shorter first");
    const last = asked.at(-1).messages.at(-1);
    expect(last.content).toEqual([
      { type: "tool_result", tool_use_id: "call-3", content: "The owner did not confirm this. Nothing was made, spent or posted.", is_error: true },
      { type: "text", text: "Wait, make it shorter first" },
    ]);
    expect(done(instead).waiting).toBe(false);
    expect(env.CONTENT.created).toHaveLength(0);
  });

  it("changes a draft's scenes, voice and style, and never runs what it can't price", async () => {
    const { env, sqlite, script, asked, admin, send, newChat } = await setup();
    admin();
    const chat = await newChat();
    const draftOf = (request: any) => JSON.parse(request.messages.find((m: any) => m.role === "user" && m.content[0]?.tool_use_id === "call-1").content[0].content).draft;
    script.push(
      use(1, "write_draft", { prompt: "An octopus", seconds: 15 }),
      (r: any) => use(2, "edit_draft", {
        draft: draftOf(r), title: "The jar", style: "festive",
        change_scenes: [{ scene: 1, text: "A tiny octopus found a jar." }], remove_scenes: [2],
        add_scenes: [{ after: 3, text: "And it never left.", picture: "Close-up of an orange octopus asleep inside a glass jar on the sea floor" }],
      }),
      (r: any) => use(3, "edit_draft", { draft: draftOf(r), remove_scenes: [9] }),
      use(4, "make_video", { draft: "no-such-draft" }),
      say("Done."),
    );
    const events = await send(chat, "Draft and tighten it");
    const edited = JSON.parse(results(asked[2])[0].content);
    expect(edited).toMatchObject({ title: "The jar", style: "festive" });
    expect(edited.scenes.map((s: any) => s.text)).toEqual(["A tiny octopus found a jar.", lines[2], "And it never left."]);
    const stored = JSON.parse((sqlite.prepare("SELECT spec FROM agent_drafts").get() as any).spec);
    expect(stored.scenes.map((s: any) => s.text)).toEqual(["A tiny octopus found a jar.", lines[2], "And it never left."]);
    // A scene that isn't there, and a draft that isn't there: said to the model, nothing changed, nothing made or asked.
    expect(results(asked[3])[0]).toMatchObject({ is_error: true, content: "The draft has 3 scenes: there is no scene 9." });
    expect(results(asked[4])[0]).toMatchObject({ is_error: true });
    expect(results(asked[4])[0].content).toMatch(/^Draft not found/);
    expect(events.find((e) => e.event === "action")).toBeUndefined();
    expect(events.filter((e) => e.event === "step" && e.state === "failed").map((e) => e.tool)).toEqual(["edit_draft", "make_video"]);
    expect(env.CONTENT.created).toHaveLength(0);
  });

  it("has the site's skills and the owner's own, and loads one when asked", async () => {
    const { env, sqlite, user, script, asked, admin, send, newChat } = await setup();
    admin();
    const skill = (body: object) => call(worker, env, "POST", "/api/agent/skills", body, user.cookie);
    expect((await skill({ name: "Product ads", description: "How to plan an ad for a product.", body: "Open on the product in use. Three scenes.", site: true })).status).toBe(201);
    expect((await skill({ name: "My tone", description: "The channel's voice.", body: "Dry humour, short sentences." })).status).toBe(201);
    expect((await skill({ name: "Off", description: "Not used.", body: "Never loaded.", enabled: false })).status).toBe(201);
    // Another person has the site's skills, never this one's own; the site's are an administrator's to write and change.
    const other = signedIn(sqlite, "other@example.com");
    const theirs = (await call(worker, env, "GET", "/api/agent/skills", undefined, other.cookie)).data;
    expect(theirs.skills.map((s: any) => [s.name, s.site])).toEqual([["Product ads", true]]);
    expect(theirs.canEditSite).toBe(false);
    expect((await call(worker, env, "POST", "/api/agent/skills", { name: "Mine for all", description: "For everyone.", body: "Do this.", site: true }, other.cookie)).data.error).toBe("Only administrators add skills for everyone.");
    expect((await call(worker, env, "DELETE", `/api/agent/skills/${theirs.skills[0].id}`, undefined, other.cookie)).status).toBe(404);
    const listed = (await call(worker, env, "GET", "/api/agent/skills", undefined, user.cookie)).data;
    expect(listed.skills.map((s: any) => [s.name, s.site, s.enabled])).toEqual([["My tone", false, true], ["Off", false, false], ["Product ads", true, true]]);
    expect(listed.canEditSite).toBe(true);
    const chat = await newChat();
    script.push(use(1, "load_skill", { name: "my tone" }), use(2, "load_skill", { name: "Off" }), say("Loaded."));
    await send(chat, "Use my tone");
    // The instructions list the skills by name and what they are for; a skill's text comes only when it is loaded.
    expect(asked[0].system).toContain("- My tone: The channel's voice.");
    expect(asked[0].system).toContain("- Product ads: How to plan an ad for a product.");
    expect(asked[0].system).not.toContain("Dry humour");
    expect(asked[0].system).not.toContain("Not used.");
    expect(JSON.parse(results(asked[1])[0].content)).toEqual({ name: "My tone", instructions: "Dry humour, short sentences." });
    expect(results(asked[2])[0]).toMatchObject({ is_error: true });
    // Changed and deleted by their owner.
    const mine = listed.skills.find((s: any) => s.name === "My tone");
    expect((await call(worker, env, "PUT", `/api/agent/skills/${mine.id}`, { name: "My tone", description: "The channel's voice.", body: "Warm and plain." }, user.cookie)).status).toBe(200);
    expect((await call(worker, env, "DELETE", `/api/agent/skills/${mine.id}`, undefined, user.cookie)).status).toBe(200);
    expect((await call(worker, env, "DELETE", `/api/agent/skills/${mine.id}`, undefined, user.cookie)).status).toBe(404);
  });

  it("asks before it drafts, with answers to tap, and waits for the owner", async () => {
    const { env, user, script, asked, admin, send, newChat } = await setup();
    admin();
    const chat = await newChat();
    // The question is the tool's own: the model writes no other words, and the owner still reads what is asked.
    script.push(use(1, "suggest_replies", { question: "How long should it be?", options: ["15 seconds", "30 seconds", "You choose"] }));
    const first = await send(chat, "A Christmas tale");
    // The instructions say what to ask and what a second costs; the question ends the turn, the model is not asked again.
    expect(asked).toHaveLength(1);
    expect(asked[0].system).toContain("1 credit for every started 20 seconds");
    expect(asked[0].system).toContain("ask before drafting");
    expect(first.filter((e) => e.event === "text").map((e) => e.text)).toEqual(["How long should it be?"]);
    expect(first.find((e) => e.event === "card").card).toEqual({ type: "replies", options: ["15 seconds", "30 seconds", "You choose"] });
    expect(done(first).items.at(-1)).toMatchObject({ kind: "assistant", text: "How long should it be?", cards: [{ type: "replies" }] });
    expect(done(first).waiting).toBe(false);
    // The answer follows the buttons' result, and the model goes on from both.
    script.push(say("Thirty seconds it is."));
    await send(chat, "30 seconds");
    expect(asked[1].messages.slice(-2).map((m: any) => [m.role, m.content.map((b: any) => b.type)])).toEqual([["user", ["tool_result"]], ["user", ["text"]]]);
    // The model reads later that it asked the question, in words before the buttons.
    expect(asked[1].messages.at(-3)).toMatchObject({ role: "assistant", content: [{ type: "text", text: "How long should it be?" }, { type: "tool_use", name: "suggest_replies" }] });
    expect(asked[0].tools.find((t: any) => t.name === "suggest_replies").input_schema.required).toEqual(["question", "options"]);
    expect(asked[0].system).toContain("never leave them without words");
    // Words the model wrote beside the question stay, and the question is not said twice when they are the same.
    script.push({ content: [{ type: "text", text: "I listened to it." }, { type: "tool_use", id: "call-7", name: "suggest_replies", input: { question: "Does it already have subtitles?", options: ["Yes", "No"] } }], stop_reason: "tool_use" });
    const both = await send(chat, "And the video?");
    expect(both.filter((e) => e.event === "text").map((e) => e.text)).toEqual(["I listened to it.", "Does it already have subtitles?"]);
    expect(done(both).items.at(-1).text).toBe("I listened to it.\n\nDoes it already have subtitles?");
    script.push({ content: [{ type: "text", text: "Does it already have subtitles?" }, { type: "tool_use", id: "call-8", name: "suggest_replies", input: { question: "Does it already have subtitles?", options: ["Yes", "No"] } }], stop_reason: "tool_use" });
    const once = await send(chat, "Sorry?");
    expect(once.filter((e) => e.event === "text").map((e) => e.text)).toEqual(["Does it already have subtitles?"]);
    // Buttons without a question are not shown: the model is told, and asks properly.
    script.push(use(9, "suggest_replies", { options: ["Yes", "No"] }), use(10, "suggest_replies", { question: "Shall I add subtitles?", options: ["Yes", "No"] }));
    const fixed = await send(chat, "Go on");
    expect(results(asked.at(-1))[0]).toMatchObject({ is_error: true, content: expect.stringContaining("Give the question") });
    expect(fixed.filter((e) => e.event === "card").map((e) => e.card)).toEqual([{ type: "replies", options: ["Yes", "No"] }]);
    expect(done(fixed).items.at(-1)).toMatchObject({ text: "Shall I add subtitles?", cards: [{ type: "replies" }] });
    // The answer is sent as a stream of events that nothing in between holds back.
    const raw = await call(worker, env, "POST", `/api/agent/chats/${chat}/messages`, { text: "Thanks" }, user.cookie);
    expect(raw.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");
    expect(raw.headers.get("Cache-Control")).toBe("no-store, no-transform");
  });

  it("sends the model's words as it writes them, and asks for them whole when the stream can't be read", async () => {
    const { script, asked, admin, send, newChat } = await setup();
    admin();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const chat = await newChat();
      script.push(use(1, "get_account", {}, "Let me check your credits."), say("You have plenty left."));
      const first = await send(chat, "How many credits do I have?");
      // Asked as a stream; the words arrive in pieces, then whole; the call's arguments are put together from theirs.
      expect(asked.map((r) => r.stream)).toEqual([true, true]);
      expect(first.filter((e) => ["delta", "text", "step"].includes(e.event)).map((e) => (e.event === "step" ? `${e.tool}:${e.state}` : `${e.event}:${e.text}`))).toEqual([
        "delta:Let me check ", "delta:your credits.", "text:Let me check your credits.", "get_account:start", "get_account:done",
        "delta:You have pl", "delta:enty left.", "text:You have plenty left.",
      ]);
      // The answer put together from the stream goes back whole in the same turn, its thinking with it.
      expect(asked[1].messages[1].content).toEqual([thinking(1), { type: "text", text: "Let me check your credits." }, { type: "tool_use", id: "call-1", name: "get_account", input: {} }]);
      // A stream that holds no answer: what was shown is taken back and the answer asked for whole. From then on
      // answers are asked for whole at once, so no round is paid for twice.
      const garbage = () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode("data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\ndata: [DONE]\n\n")); c.close(); } });
      script.push(garbage(), say("Hello there."), say("Still here."));
      const second = await send(chat, "Hello");
      expect(second.filter((e) => ["delta", "undo", "text"].includes(e.event)).map((e) => e.event + (e.text ? `:${e.text}` : ""))).toEqual(["undo", "text:Hello there."]);
      expect(asked.slice(2).map((r) => !!r.stream)).toEqual([true, false]);
      expect(error.mock.calls.map((c) => c[0])).toContain("Agent stream unreadable");
      await send(chat, "Are you there?");
      expect(asked.slice(4).map((r) => !!r.stream)).toEqual([false]);
    } finally {
      error.mockRestore();
    }
    // Switched off by hand: answers are asked for whole.
    const off = await setup({ AGENT_STREAM: "off" });
    off.admin();
    off.script.push(say("Whole."));
    const events = await off.send(await off.newChat(), "Hi");
    expect(off.asked[0].stream).toBeUndefined();
    expect(events.filter((e) => e.event === "delta")).toEqual([]);
    expect(events.find((e) => e.event === "text").text).toBe("Whole.");
  });

  it("reads a product from its page and drafts its ad with the photos, filmed with the site's model", async () => {
    const { env, sqlite, user, script, asked, send, newChat } = await setup();
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 1200 >> 8, 1200 & 255, 1200 >> 8, 1200 & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9, ...new Uint8Array(300)]);
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "https://northwind.shop/products/aqua") return new Response(`<script type="application/ld+json">{"@type":"Product","name":"Aqua Steel","description":"Cold for 24 hours.","image":["https://cdn.northwind.shop/a.jpg"],"offers":{"price":"29.90","priceCurrency":"EUR"}}</script>`, { headers: { "Content-Type": "text/html" } });
      if (url === "https://cdn.northwind.shop/a.jpg") return new Response(jpeg.slice(), { headers: { "Content-Type": "image/jpeg" } });
      throw new Error("unexpected " + url);
    });
    try {
      const chat = await newChat();
      script.push(
        use(1, "import_product", { url: "https://northwind.shop/products/aqua" }),
        (r: any) => {
          const product = JSON.parse(results(r)[0].content);
          return use(2, "write_draft", { type: "ad", prompt: "Aqua Steel, a steel bottle that keeps drinks cold for 24 hours.", seconds: 15, product_photos: product.product_photos, product_name: product.name });
        },
        say("Here is the ad."),
      );
      const events = await send(chat, "Make an ad for https://northwind.shop/products/aqua");
      // The page's words reach the model; its photo is the owner's file now, and shows in the chat.
      const product = JSON.parse(results(asked[1])[0].content);
      expect(product).toMatchObject({ name: "Aqua Steel", description: "Cold for 24 hours.", price: "29.90 EUR" });
      expect(product.product_photos).toHaveLength(1);
      const cards = events.filter((e) => e.event === "card").map((e) => e.card);
      expect(cards[0]).toMatchObject({ type: "media", items: [{ source: "file", id: product.product_photos[0], show: "image" }] });
      // The ad is drafted with the photo, as an ad, with the site's model (an ordinary account has no choice of one).
      expect(cards[1]).toMatchObject({ type: "draft", template: "ad" });
      const spec = JSON.parse((sqlite.prepare("SELECT spec FROM agent_drafts").get() as any).spec);
      expect(spec).toMatchObject({ kind: "ad", product: { assets: product.product_photos, name: "Aqua Steel", model: "minimax" } });
      expect(asked[0].tools.map((t: any) => t.name)).toContain("import_product");
      expect(asked[0].system).toContain("call import_product");
      // An ad without photos is not drafted: the model is told what is missing.
      script.push(use(4, "write_draft", { type: "ad", prompt: "A bottle", seconds: 15 }), say("I need photos."));
      await send(chat, "Another one");
      expect(results(asked.at(-1))[0]).toMatchObject({ is_error: true, content: "Add a photo of the product first." });
      expect((await call(worker, env, "GET", "/api/media?type=image", undefined, user.cookie)).data.assets).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("posts a made video to the owner's channels only when they confirm where and when", async () => {
    const { env, sqlite, user, script, asked, send, decide, newChat } = await setup();
    const t = Math.floor(Date.now() / 1000);
    // A made video, and two connected channels (and someone else's, which is never the owner's to post to).
    const video = crypto.randomUUID(), file = crypto.randomUUID();
    sqlite.prepare("INSERT INTO videos(id,user_id,spec,hook,caption,title,status,render_status,duration,created_at,updated_at) VALUES (?,?,?,?,?,?,'approved','ready',30,?,?)")
      .run(video, user.id, JSON.stringify({ narration: { kind: "upload", assetId: crypto.randomUUID() }, scenes: [{ text: "Meet the new blender.", source: "library", libraryId: crypto.randomUUID() }], caption: "Meet the new blender." }), "Meet the new blender.", "Meet the new blender.", "The quiet blender", t, t);
    sqlite.prepare("INSERT INTO media_assets(id,user_id,video_id,kind,name,object_key,mime,bytes,duration,meta,created_at,updated_at) VALUES (?,?,?,'render','Video',?,'video/mp4',4096,30,'{}',?,?)").run(file, user.id, video, `media/${user.id}/${video}/${file}.mp4`, t, t);
    sqlite.prepare("UPDATE videos SET video_asset=? WHERE id=?").run(file, video);
    const other = signedIn(sqlite, "other@example.com");
    const account = async (platform: string, owner = user.id, status = "active") => {
      const id = crypto.randomUUID();
      sqlite.prepare("INSERT INTO social_accounts(id,user_id,platform,external_id,name,handle,credentials,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .run(id, owner, platform, `${platform}-${id.slice(0, 8)}`, `${platform} account`, "brandco", await seal(env, { accessToken: "a", refreshToken: "r", expiresAt: t + 86400 }), status, t, t);
      return id;
    };
    const tiktok = await account("tiktok"), youtube = await account("youtube"), theirs = await account("tiktok", other.id);
    const posts = () => sqlite.prepare("SELECT platform,scheduled_at,private,made_for_kids,status FROM publications ORDER BY platform").all() as any[];
    // A time three days on, as the owner says it: their clock, in Sofia.
    const then = (Math.floor(t / 60) + 3 * 24 * 60) * 60;
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sofia", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(then * 1000)).map((p) => [p.type, p.value]));
    const local = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
    const chat = await newChat();
    script.push(
      use(1, "list_channels", {}),
      // YouTube asks whether it is made for kids: without the owner's answer nothing is offered.
      use(2, "publish_video", { video, channels: [tiktok, youtube], at: local }),
      // Someone else's channel is not there.
      use(3, "publish_video", { video, channels: [theirs], at: local }),
      use(4, "publish_video", { video, channels: [tiktok, youtube], at: local, made_for_kids: false }, "Here is where it will go."),
    );
    const first = await send(chat, "Post the blender video on TikTok and YouTube on Thursday evening", user.cookie, "Europe/Sofia");
    // The model is told the owner's time and time zone, and how posting works.
    expect(asked[0].system).toContain("time zone Europe/Sofia");
    expect(asked[0].system).toContain("publish_video");
    expect(asked[0].tools.map((x: any) => x.name)).toEqual(expect.arrayContaining(["list_channels", "publish_video", "list_posts"]));
    expect(JSON.parse(results(asked[1])[0].content).channels).toEqual([
      { id: tiktok, network: "TikTok", name: "tiktok account (@brandco)", works: true },
      { id: youtube, network: "YouTube", name: "youtube account (@brandco)", works: true },
    ]);
    expect(results(asked[2])[0]).toMatchObject({ is_error: true, content: expect.stringContaining("made for kids") });
    expect(results(asked[3])[0]).toMatchObject({ is_error: true, content: "Social account not found." });
    // The post waits: the chat shows the channels and the time (the owner's 'local' time, read in their zone), and nothing is scheduled.
    const action = first.find((e) => e.event === "action").action;
    expect(action).toEqual({ id: "call-4", tool: "publish_video", summary: "The quiet blender", credits: 0, status: "pending", publish: { channels: ["TikTok · tiktok account (@brandco)", "YouTube · youtube account (@brandco)"], at: then, private: false } });
    expect(done(first).waiting).toBe(true);
    expect(posts()).toEqual([]);
    // Declined: nothing is posted.
    script.push(say("Okay, I won't post it."));
    await decide(chat, "call-4", "decline", "Europe/Sofia");
    expect(results(asked.at(-1))[0]).toMatchObject({ tool_use_id: "call-4", is_error: true });
    expect(posts()).toEqual([]);
    // Asked again, privately on TikTok and now: confirmed, it is scheduled as the Publish screen schedules it.
    script.push(use(6, "publish_video", { video, channels: [tiktok], private: true }));
    const second = await send(chat, "Then post it privately on TikTok now", user.cookie, "Europe/Sofia");
    expect(second.find((e) => e.event === "action").action).toMatchObject({ credits: 0, publish: { channels: ["TikTok · tiktok account (@brandco)"], at: null, private: true } });
    expect(posts()).toEqual([]);
    script.push(use(7, "list_posts", { video }), say("It is on its way."));
    const confirmed = await decide(chat, "call-6", "confirm", "Europe/Sofia");
    expect(posts()).toMatchObject([{ platform: "tiktok", private: 1, status: "scheduled" }]);
    expect(posts()[0].scheduled_at).toBeGreaterThan(t);
    expect(posts()[0].scheduled_at).toBeLessThan(t + 600);
    expect(JSON.parse(results(asked.at(-2))[0].content)).toMatchObject({ posts: [{ network: "TikTok", channel: "tiktok account", status: "scheduled" }] });
    expect(JSON.parse(results(asked.at(-1))[0].content).posts).toMatchObject([{ network: "TikTok", status: "scheduled", private: true }]);
    expect(done(confirmed).items.at(-3)).toMatchObject({ actions: [{ status: "confirmed", publish: { private: true } }], steps: [{ tool: "publish_video", ok: true }] });
    // A time in the owner's zone, confirmed: the two posts are scheduled for it, with YouTube's answer.
    script.push(use(9, "publish_video", { video, channels: [youtube], at: local, made_for_kids: false }));
    await send(chat, "And on YouTube on Thursday evening", user.cookie, "Europe/Sofia");
    script.push(say("Scheduled."));
    await decide(chat, "call-9", "confirm", "Europe/Sofia");
    expect(posts().find((p) => p.platform === "youtube")).toMatchObject({ scheduled_at: then, made_for_kids: 0, status: "scheduled" });
    // A video still being made is not posted, and a time that can't be read is said so.
    sqlite.prepare("UPDATE videos SET render_status='running' WHERE id=?").run(video);
    script.push(use(11, "publish_video", { video, channels: [tiktok] }), use(12, "publish_video", { video, channels: [tiktok], at: "tomorrow at six" }), say("It isn't ready yet."));
    const early = await send(chat, "Post it again");
    expect(early.find((e) => e.event === "action")).toBeUndefined();
    expect(results(asked.at(-2))[0]).toMatchObject({ is_error: true, content: "This video is still being made. Post it when it's ready." });
    expect(results(asked.at(-1))[0]).toMatchObject({ is_error: true, content: expect.stringContaining("YYYY-MM-DDTHH:MM") });
    // Without the browser's time zone the times are UTC.
    expect(asked.at(-1).system).toContain("time zone UTC");
    expect(posts()).toHaveLength(2);
  });

  it("brings scenes to life: in a draft for its price, and in a made video once the owner confirms the cost", async () => {
    const { env, sqlite, user, script, asked, send, decide, newChat } = await setup();
    const t = Math.floor(Date.now() / 1000);
    const chat = await newChat();
    const draftOf = (request: any) => JSON.parse(request.messages.find((m: any) => m.role === "user" && m.content[0]?.tool_use_id === "call-1").content[0].content);
    // A draft: every picture as a clip, then the first one still again. The price follows.
    script.push(
      use(1, "write_draft", { prompt: "An octopus", seconds: 15 }),
      (r: any) => use(2, "edit_draft", { draft: draftOf(r).draft, animate_all: true }),
      (r: any) => use(3, "edit_draft", { draft: draftOf(r).draft, still_scenes: [1] }),
      (r: any) => use(4, "edit_draft", { draft: draftOf(r).draft, animate_scenes: [9] }),
      say("Two scenes move now."),
    );
    const drafted = await send(chat, "A video about an octopus, with moving scenes");
    expect(asked[0].system).toContain("never say scenes can't move");
    expect(asked[0].tools.map((x: any) => x.name)).toContain("animate_video");
    const plain = draftOf(asked[1]), all = JSON.parse(results(asked[2])[0].content), two = JSON.parse(results(asked[3])[0].content);
    expect(plain.scenes.some((s: any) => s.moves)).toBe(false);
    expect(all.scenes.map((s: any) => !!s.moves)).toEqual([true, true, true]);
    expect(all.credits).toBe(plain.credits + 3 * CLIP_CREDITS.regular);
    expect(two.scenes.map((s: any) => !!s.moves)).toEqual([false, true, true]);
    expect(two.credits).toBe(plain.credits + 2 * CLIP_CREDITS.regular);
    expect(results(asked[4])[0]).toMatchObject({ is_error: true, content: "The draft has 3 scenes: there is no scene 9." });
    // The draft's card marks the scenes that move.
    expect(drafted.filter((e) => e.event === "card").at(-1).card.scenes.map((s: any) => !!s.clip)).toEqual([false, true, true]);
    // A made video of three still pictures.
    const video = crypto.randomUUID(), file = crypto.randomUUID(), voice = crypto.randomUUID(), pictures = [0, 1, 2].map(() => crypto.randomUUID());
    const asset = sqlite.prepare("INSERT INTO media_assets(id,user_id,video_id,kind,name,object_key,mime,bytes,duration,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,4096,?,'{}',?,?)");
    const scenes = lines.map((text, n) => ({ text, description: `A reef, moment ${n + 1}`, keys: [], imageId: pictures[n] }));
    const drawn = storySpec.parse({ format: "story", title: "The octopus and the jar", narration: { kind: "voice", voiceId: "george" }, scenes });
    // Its voice is recorded: every word on its clock, four seconds a scene.
    const words = drawn.scenes.flatMap((s, n) => s.text.split(" ").map((text, i, all) => ({ text, start: n * 4 + (i * 3.6) / all.length, end: n * 4 + ((i + 1) * 3.6) / all.length })));
    const spec = { ...drawn, generated: { key: narrationKey(narrationVoice("george", drawn.scenes), voicedScript(drawn.scenes)), voiceAssetId: voice, words } };
    expect(narrationCurrent(spec)).toBe(true);
    sqlite.prepare("INSERT INTO videos(id,user_id,spec,hook,caption,title,status,render_status,duration,created_at,updated_at) VALUES (?,?,?,?,?,?,'approved','ready',12,?,?)").run(video, user.id, JSON.stringify(spec), lines[0], "", spec.title, t, t);
    pictures.forEach((id) => asset.run(id, user.id, video, "ai_image", "Picture", `media/${user.id}/${id}.jpg`, "image/jpeg", 0, t, t));
    asset.run(file, user.id, video, "render", "Video", `media/${user.id}/${file}.mp4`, "video/mp4", 12, t, t);
    asset.run(voice, user.id, video, "voice", "Voice", `media/${user.id}/${voice}.mp3`, "audio/mpeg", 12, t, t);
    sqlite.prepare("UPDATE videos SET video_asset=? WHERE id=?").run(file, video);
    const used = () => (sqlite.prepare("SELECT used FROM usage_windows WHERE id LIKE ?").get(`${user.id}:sub_%`) as any).used as number;
    const stored = () => JSON.parse((sqlite.prepare("SELECT spec FROM videos WHERE id=?").get(video) as any).spec);
    // Asked to make it move: the cost is shown and nothing is made.
    script.push(use(6, "animate_video", { video, scenes: [7] }), use(7, "animate_video", { video }));
    const offered = await send(chat, "Make the scenes of that video move");
    expect(results(asked.at(-1))[0]).toMatchObject({ is_error: true, content: "The video has 3 scenes: there is no scene 7." });
    expect(offered.find((e) => e.event === "action").action).toEqual({ id: "call-7", tool: "animate_video", summary: "The octopus and the jar", credits: 3 * CLIP_CREDITS.regular, status: "pending" });
    expect(stored().scenes.every((s: any) => s.source === "image")).toBe(true);
    expect(env.CONTENT.created).toHaveLength(0);
    // Declined, then asked for two scenes in high quality and confirmed: the video is made again with those as clips.
    script.push(say("Okay."));
    await decide(chat, "call-7", "decline");
    script.push(use(9, "animate_video", { video, scenes: [1, 3], quality: "high" }));
    const again = await send(chat, "Only the first and the last, in high quality");
    expect(again.find((e) => e.event === "action").action).toMatchObject({ credits: 2 * CLIP_CREDITS.high });
    const spent = used();
    script.push(say("It is being made again."));
    const confirmed = await decide(chat, "call-9", "confirm");
    expect(used() - spent).toBe(2 * CLIP_CREDITS.high);
    expect(env.CONTENT.created).toHaveLength(1);
    expect(stored().scenes.map((s: any) => [s.source, s.clipQuality, s.imageId])).toEqual([["clip", "high", pictures[0]], ["image", "regular", pictures[1]], ["clip", "high", pictures[2]]]);
    expect(JSON.parse(results(asked.at(-1))[0].content)).toMatchObject({ video, scenes: 2, credits: 2 * CLIP_CREDITS.high, status: "queued" });
    expect(done(confirmed).items.at(-2)).toMatchObject({ cards: [{ type: "video", id: video }], steps: [{ tool: "animate_video", ok: true }] });
    // While it is made it can't be changed again, and a video with nothing still to move is said so.
    script.push(use(11, "animate_video", { video }), say("It is still being made."));
    const busy = await send(chat, "And the middle one too");
    expect(busy.find((e) => e.event === "action")).toBeUndefined();
    expect(results(asked.at(-1))[0]).toMatchObject({ is_error: true, content: expect.stringContaining("isn't made yet") });
  });

  it("edits a video the owner attaches: waits until it is listened to, then cuts it whole with graphics once they confirm", async () => {
    const { env, sqlite, user, script, asked, send, decide, newChat } = await setup();
    setAgentWaiting(1, 30);
    // A talk of five sentences, uploaded and checked, not listened to yet.
    const words = Array.from({ length: 40 }, (_, i) => ({ text: i % 8 === 7 ? `end${i >> 3}.` : `word${i}`, start: i * 0.4, end: i * 0.4 + 0.3 }));
    const video = crypto.randomUUID();
    sqlite.prepare("INSERT INTO media_assets(id,user_id,kind,name,object_key,mime,bytes,duration,width,height,status,meta,created_at,updated_at) VALUES (?,?,'upload','Mortgage tips.mp4',?,'video/mp4',5000,16.5,1080,1920,'ready',?,1,1)")
      .run(video, user.id, `media/${user.id}/${video}.mp4`, JSON.stringify({ hasAudio: true }));
    await env.MEDIA.put(`media/${user.id}/${video}.mp4`, new Uint8Array(5000).fill(7), { httpMetadata: { contentType: "video/mp4" } });
    const chat = await newChat();
    // Attached to a message: the chat shows the file, the model reads which video it is and what to do first.
    script.push(use(1, "prepare_video", { video }), say("I'm listening to your video. Ask me again in a moment."));
    const first = await send(chat, "Edit this like a pro", user.cookie, undefined, [video]);
    expect(done(first).items[0]).toMatchObject({ kind: "user", text: "Edit this like a pro", files: [{ id: video, name: "Mortgage tips.mp4" }] });
    const told = asked[0].messages[0].content;
    expect(told[0]).toEqual({ type: "text", text: "Edit this like a pro" });
    expect(told[1].text).toContain(`"Mortgage tips.mp4", id ${video}, 17 seconds`);
    expect(asked[0].system).toContain("prepare_video");
    // Nobody had listened to it: listening starts (free), and the tool says it is not ready yet.
    expect(env.CONTENT.created).toHaveLength(1);
    expect(JSON.parse(results(asked[1])[0].content)).toMatchObject({ video, ready: false, note: expect.stringContaining("Call prepare_video again") });
    // Someone else's video, or one that is gone, can't be attached.
    expect((await call(worker, env, "POST", `/api/agent/chats/${chat}/messages`, { text: "And this", attachments: [crypto.randomUUID()] }, user.cookie)).status).toBe(400);
    expect((await call(worker, env, "POST", `/api/agent/chats/${chat}/messages`, { text: "", attachments: [] }, user.cookie)).status).toBe(400);
    // Its speech is found. Now it is ready, and short enough to edit whole.
    sqlite.prepare("UPDATE media_assets SET meta=? WHERE id=?").run(JSON.stringify({ hasAudio: true, speech: { status: "found", at: 1, language: "bul" }, transcript: { language: "bul", words } }), video);
    env.CONTENT.created.splice(0);
    // The graphics are planned first (free): the style that suits the talk and what would be shown, for the owner to agree to.
    const model = env.AI.run;
    env.AI.run = async (name: string, request: any) => (name === DEFAULT_AGENT_MODEL ? model(name, request) : {
      status: "completed",
      output_text: JSON.stringify({ style: "classic", title: { text: "Things the bank", accent: "never tells you", icon: "landmark" }, steps: [{ n: 1, label: "Step", from: 8, to: 23 }], lists: [], terms: [{ text: "APR", note: "the real price", icon: "percent", full: true, from: 26, to: 31 }] }),
    });
    // As the model often does it: tools, then a question with buttons and no words of its own.
    const question = "I planned graphics in the Classic style, which suits a talk about banks. Does the video already have subtitles or a title on it?";
    script.push(use(3, "prepare_video", { video }), use(4, "plan_graphics", { video, whole: true }), use(5, "suggest_replies", { question, options: ["No subtitles yet", "It already has subtitles"] }));
    const planned = await send(chat, "Is it ready?");
    // The owner sees the plan itself as a card, then the question in words, then the answers to tap.
    expect(planned.filter((e) => e.event === "card").map((e) => e.card)).toEqual([
      { type: "graphics", style: "classic", items: [{ kind: "title", text: "Things the bank never tells you" }, { kind: "step", text: "1 Step" }, { kind: "term", text: "APR: the real price" }] },
      { type: "replies", options: ["No subtitles yet", "It already has subtitles"] },
    ]);
    expect(planned.filter((e) => e.event === "text").map((e) => e.text)).toEqual([question]);
    expect(done(planned).items.slice(-2).map((i: any) => [i.text, i.cards.map((c: any) => c.type)])).toEqual([["", ["graphics"]], [question, ["replies"]]]);
    expect(JSON.parse(results(asked.at(-2))[0].content)).toMatchObject({ video, ready: true, language: "bul", wholeAsOneClip: true });
    const told2 = JSON.parse(results(asked.at(-1))[0].content);
    expect(told2).toMatchObject({ video, start: 0, end: 16.5, style: "classic", graphics: ["Title card: Things the bank never tells you", "Step label: 1 Step", "Key term: APR: the real price"] });
    expect(told2.otherStyles.map((s: string) => s.split(":")[0])).toEqual(["modern", "bold", "minimal"]);
    expect(planned.find((e) => e.event === "action")).toBeUndefined();
    expect(asked.at(-1).system).toContain("whether the video already has subtitles");
    // The owner says it already has subtitles and wants the Bold style: the clip is asked for without captions or a title.
    script.push(use(6, "make_clip", { source: video, whole: true, graphics: true, color: "#12a37f", captions: false, hookTitle: false, graphicsStyle: "bold" }, "Here is what it costs."));
    const second = await send(chat, "It already has subtitles. Use the bold style.");
    // Cutting it costs a credit: shown, nothing made.
    expect(second.find((e) => e.event === "action").action).toMatchObject({ id: "call-6", tool: "make_clip", credits: 1, status: "pending" });
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM videos").get() as any).n).toBe(0);
    // Confirmed: the whole video is made into one clip with the graphics that were planned (the model is not asked again),
    // in the style the owner chose, with no captions over the ones the video has.
    let again = 0;
    const withPlan = env.AI.run;
    env.AI.run = async (name: string, request: any) => { if (name !== DEFAULT_AGENT_MODEL) again++; return withPlan(name, request); };
    script.push(say("Your video is being edited."));
    const confirmed = await decide(chat, "call-6", "confirm");
    expect(again).toBe(0);
    const made = sqlite.prepare("SELECT id,spec FROM videos").get() as any, spec = JSON.parse(made.spec);
    expect(spec).toMatchObject({ format: "highlight", source: { assetId: video, start: 0, end: 16.5 }, headline: null, captions: { enabled: false }, graphics: { color: "#12a37f", style: "bold", position: "low" } });
    expect(spec.graphics.items[0]).toMatchObject({ kind: "title", icon: "landmark" });
    expect(spec.graphics.items.map((g: any) => g.kind)).toEqual(["title", "step", "term"]);
    expect(env.CONTENT.created).toHaveLength(1);
    expect(done(confirmed).items.at(-2)).toMatchObject({ cards: [{ type: "video", id: made.id }], steps: [{ tool: "make_clip", ok: true }] });
    // A message with only a video is a message; a video that hasn't been listened to gets no graphics.
    const silent = crypto.randomUUID();
    sqlite.prepare("INSERT INTO media_assets(id,user_id,kind,name,object_key,mime,bytes,duration,width,height,status,meta,created_at,updated_at) VALUES (?,?,'upload','B-roll.mp4',?,'video/mp4',5000,20,1080,1920,'ready',?,1,1)")
      .run(silent, user.id, `media/${user.id}/${silent}.mp4`, JSON.stringify({ hasAudio: false }));
    script.push(use(8, "prepare_video", { video: silent }), use(9, "make_clip", { source: silent, whole: true, graphics: true }), say("Nobody speaks in it."));
    const third = await send(chat, "", user.cookie, undefined, [silent]);
    expect(done(third).items.find((i: any) => i.files?.[0]?.id === silent)).toMatchObject({ kind: "user", text: "" });
    expect(JSON.parse(results(asked.at(-2))[0].content)).toMatchObject({ ready: false, note: expect.stringContaining("Nobody speaks") });
    expect(results(asked.at(-1))[0]).toMatchObject({ is_error: true, content: expect.stringContaining("hasn't been listened to") });
    expect(third.find((e) => e.event === "action")).toBeUndefined();
  });

  it("makes an avatar video: shows the presenters, drafts with the one chosen, changes it, and makes it once the cost is confirmed", async () => {
    const { env, sqlite, script, asked, send, decide, newChat } = await setup({ HEYGEN_API_KEY: "hg" });
    const pid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const avatar = (n: number, name: string, gender: string, engines: string[], preview: string | null) =>
      sqlite.prepare("INSERT INTO avatars(id,look_id,name,gender,engines,preview_key,stock,active,sort,created_at,updated_at) VALUES(?,?,?,?,?,?,0,1,?,1,1)").run(pid(n), `look-${n}`, name, gender, JSON.stringify(engines), preview, n);
    avatar(1, "Anna", "female", ["avatar_iv"], "avatars/a/preview.jpg");
    avatar(2, "Boris", "male", ["avatar_iv", "avatar_v"], null);
    const chat = await newChat();
    const draftOf = (request: any) => JSON.parse(request.messages.find((m: any) => m.role === "user" && m.content[0]?.tool_use_id === "call-3").content[0].content).draft;
    script.push(
      use(1, "list_presenters", {}),
      (r: any) => use(2, "show_media", { items: JSON.parse(results(r)[0].content).presenters.map((p: any) => ({ source: "presenter", id: p.id, note: p.gender })) }),
      use(3, "write_draft", { type: "avatar", prompt: "An octopus that moves into a jar", seconds: 15, presenter: pid(1) }),
      (r: any) => use(4, "edit_draft", { draft: draftOf(r), presenter: pid(2), presenter_quality: "high" }),
      (r: any) => use(5, "edit_draft", { draft: draftOf(r), presenter: "somebody" }),
      (r: any) => use(6, "edit_draft", { draft: draftOf(r), presenter_layout: "mix" }),
      (r: any) => use(7, "edit_draft", { draft: draftOf(r), remove_presenter: true }),
      (r: any) => use(8, "edit_draft", { draft: draftOf(r), presenter_quality: "high" }),
      (r: any) => use(9, "edit_draft", { draft: draftOf(r), presenter: pid(1), presenter_layout: "full" }),
      (r: any) => use(10, "make_video", { draft: draftOf(r) }),
    );
    const turn = await send(chat, "Make an avatar video about an octopus");
    expect(asked[0].system).toContain("On-screen presenters (avatar videos)");
    // The presenters offered, with what one costs; shown as pictures to choose from.
    expect(JSON.parse(results(asked[1])[0].content)).toMatchObject({
      presenters: [{ id: pid(1), name: "Anna", gender: "female", qualities: ["regular"], picture: true }, { id: pid(2), name: "Boris", gender: "male", qualities: ["regular", "high"], picture: false }],
      creditsPer5Seconds: { regular: 1, high: 3 },
    });
    const cards = turn.filter((e) => e.event === "card").map((e) => e.card);
    expect(cards[0]).toMatchObject({ type: "media", items: [
      { source: "presenter", show: "image", kind: "presenter", name: "Anna", url: `/api/public/avatars/${pid(1)}/preview`, note: "female" }, { source: "presenter", name: "Boris", url: null },
    ] });
    // The draft: the presenter on camera the whole video, priced with the video; its card names them.
    const out = (n: number) => JSON.parse(results(asked[n])[0].content);
    const stored = () => JSON.parse((sqlite.prepare("SELECT spec FROM agent_drafts").get() as any).spec) as StorySpec;
    const priced = (quality: "regular" | "high") => videoCredits(spokenSeconds(stored())) + presenterCredits(spokenSeconds(stored()), quality);
    expect(out(3)).toMatchObject({ type: "avatar", presenter: { id: pid(1), name: "Anna", quality: "regular", layout: "full" }, credits: priced("regular") });
    expect(cards[1]).toMatchObject({ type: "draft", template: "avatar", templateName: "Avatar video", presenter: { name: "Anna", full: true } });
    // Another presenter in high quality costs more; a name that is no presenter's is said so.
    expect(out(4)).toMatchObject({ presenter: { id: pid(2), name: "Boris", quality: "high", layout: "full" }, credits: priced("high") });
    expect(out(4).credits).toBeGreaterThan(out(3).credits);
    expect(results(asked[5])[0]).toMatchObject({ is_error: true, content: "No such presenter. Use a presenter's id from list_presenters." });
    // Between pictures, the presenter's quality stays; taken off, the video is pictures only and costs as one.
    expect(out(6)).toMatchObject({ presenter: { id: pid(2), quality: "high", layout: "mix" } });
    expect(out(7).presenter).toBeUndefined();
    expect(out(7).credits).toBe(videoCredits(spokenSeconds(stored())));
    expect(results(asked[8])[0]).toMatchObject({ is_error: true, content: "This draft has no presenter. Give a presenter's id from list_presenters." });
    // Back on camera the whole video: a presenter who has no high quality is not animated in it.
    expect(out(9)).toMatchObject({ presenter: { id: pid(1), quality: "regular", layout: "full" }, credits: priced("regular") });
    expect(stored()).toMatchObject({ presenter: { avatarId: pid(1), quality: "regular", layout: "full" }, headline: null });
    // Making it waits for the owner with the whole price, then makes the video with its presenter.
    const action = turn.find((e) => e.event === "action").action;
    expect(action).toMatchObject({ id: "call-10", tool: "make_video", credits: priced("regular"), status: "pending" });
    script.push(say("It's being made."));
    await decide(chat, "call-10", "confirm");
    expect(env.CONTENT.created).toHaveLength(1);
    expect(JSON.parse((sqlite.prepare("SELECT spec FROM videos").get() as any).spec)).toMatchObject({ presenter: { avatarId: pid(1), layout: "full" } });
    // A site without presenters says so, and drafts none.
    delete env.HEYGEN_API_KEY;
    script.push(use(11, "list_presenters", {}), use(12, "write_draft", { type: "avatar", prompt: "An octopus", presenter: pid(1) }), say("Not offered here."));
    await send(chat, "Another one");
    expect(JSON.parse(results(asked.at(-2))[0].content)).toMatchObject({ presenters: [], note: expect.stringContaining("no on-screen presenters") });
    expect(results(asked.at(-1))[0]).toMatchObject({ is_error: true, content: "On-screen presenters aren't offered on this site right now." });
  });

  it("starts a new series with review before posting on", () => {
    expect(defaultSeriesSettings().review).toBe(true);
  });

  it("says so when the model has no answer, and goes on from the next message", async () => {
    const { env, user, script, asked, admin, send, newChat } = await setup();
    admin();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const chat = await newChat();
      script.push(null);
      const failed = await send(chat, "Hello");
      expect(failed.find((e) => e.event === "error").message).toBe("The assistant couldn't answer right now. Please try again in a minute.");
      // With this turn's thinking in play, a failed request is asked once more without it.
      script.push(use(1, "get_account", {}), null, say("You have credits left."));
      const next = await send(chat, "How many credits do I have?");
      expect(next.find((e) => e.event === "text").text).toBe("You have credits left.");
      expect(JSON.stringify(asked.at(-2).messages)).toContain("sig-1");
      expect(JSON.stringify(asked.at(-1).messages)).not.toContain("sig-1");
      // A chat is its owner's, and goes when they delete it.
      expect((await call(worker, env, "GET", "/api/agent", undefined, user.cookie)).data.chats.map((c: any) => c.title)).toEqual(["Hello"]);
      expect((await call(worker, env, "DELETE", `/api/agent/chats/${chat}`, undefined, user.cookie)).status).toBe(200);
      expect((await call(worker, env, "GET", `/api/agent/chats/${chat}`, undefined, user.cookie)).status).toBe(404);
    } finally {
      error.mockRestore();
    }
  });
});
