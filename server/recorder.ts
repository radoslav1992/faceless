import { Container } from "@cloudflare/containers";
import type { Env } from "./types";
import type { DemoStep } from "../shared/demo";

// The demo recorder (recorder/server.cjs): a container of its own, never the renderer's. The renderer only reads
// this site's own files; the recorder opens customers' pages in a real browser, so it is given nothing: no
// variables, no secrets, no links to anyone's files. It answers with a recording, which the Worker downloads.

/** What the recorder is asked for (recorder/record.cjs checkedPlan): the page, the picture, and each scene's steps at its second of the voice. */
export type RecordPayload = {
  id: string; operation: "record"; url: string; width: number; height: number; scale: number;
  /** How long the recording is: the voice's length (the render's). */
  seconds: number;
  scenes: { at: number; steps: DemoStep[] }[];
  /** Its title cards (shared/demo.ts): the colour, the logo as a data URL, and when each is shown on the voice's clock. */
  cards?: { color: string; logo?: string; intro?: { title: string; line: string; until: number }; outro?: { title: string; line: string; from: number } };
};
export type RecordStatus = {
  status: "running" | "completed" | "failed"; duration?: number; error?: string; files?: number;
  /** A finished recording: how late its latest scene started (ms) and which one ran over. A failed one: where it stopped. */
  meta?: { width?: number; height?: number; late?: number; lateScene?: number; scene?: number; step?: number };
};

export class DemoRecorder extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "2m";
  // Nothing of the site's is handed to a machine that opens other people's pages.
  envVars = {};
  private stopping = false;
  /** An idle recorder is asked to stop, and killed if it still runs at the next check (as the renderer is, server/renderer.ts). */
  override async onActivityExpired() {
    if (!this.ctx.container?.running) return;
    if (this.stopping) return this.destroy();
    this.stopping = true;
    await this.stop();
  }
  override onStart() {
    this.stopping = false;
  }
}

// Two recorders, each recording one job and then stopping (a machine that opened a customer's page is not used
// again: its server exits once the job is forgotten, and the next request starts a fresh container). A job goes to
// the recorder its ID hashes to, or the other one when that one is taken (429).
export const RECORDERS = 2;
const hashSlot = (id: string) => (parseInt(id.replace(/[^0-9a-f]/gi, "").slice(0, 8), 16) || 0) % RECORDERS;
const container = (e: Env, slot: number) => e.DEMO_RECORDER!.get(e.DEMO_RECORDER!.idFromName(`demo-${slot}`));
export const recorderEnabled = (e: Env) => !!e.DEMO_RECORDER;
async function unavailable(r: Response, slot: number, what: string): Promise<never> {
  console.error("Recorder unavailable", { slot, what, status: r.status, body: (await r.text().catch(() => "")).slice(0, 300) });
  throw new Error("DEMO_UNAVAILABLE");
}

/**
 * Hands a job to a recorder: the recorded one, else the hash slot, else the other. A recorder answers 200 for a job it
 * already has and 429 only when it does not have it, so trying the next one never starts a job twice. Returns the
 * slot that holds the job, or null when all are taken (try again later).
 */
export async function submitRecording(e: Env, payload: RecordPayload, recorded: number | null, record: (slot: number) => Promise<void>) {
  if (!e.DEMO_RECORDER) throw new Error("DEMO_UNAVAILABLE");
  const first = recorded ?? hashSlot(payload.id);
  for (let n = 0; n < RECORDERS; n++) {
    const slot = (first + n) % RECORDERS;
    await record(slot);
    const r = await container(e, slot).fetch("http://recorder/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    if (r.status === 429) continue;
    if (!r.ok) await unavailable(r, slot, "submit");
    return slot;
  }
  await record(first);
  return null;
}
export async function recordingStatus(e: Env, slot: number, id: string): Promise<RecordStatus> {
  const r = await container(e, slot).fetch(`http://recorder/jobs/${id}`);
  // The recorder restarted and no longer knows the job.
  if (r.status === 404) return { status: "failed", error: "DEMO_LOST" };
  if (!r.ok) await unavailable(r, slot, "status");
  return r.json() as Promise<RecordStatus>;
}
export async function recordingFile(e: Env, slot: number, id: string) {
  const r = await container(e, slot).fetch(`http://recorder/jobs/${id}/file/0`);
  if (!r.ok) await unavailable(r, slot, "file");
  return r;
}
/** Best effort: forgets a finished job or stops one still running; the recorder then stops itself. */
export async function releaseRecording(e: Env, slot: number, id: string) {
  if (!e.DEMO_RECORDER) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      container(e, slot).fetch(`http://recorder/jobs/${id}`, { method: "DELETE" }),
      new Promise((resolve) => { timer = setTimeout(resolve, 10000); }),
    ]);
  } catch { /* The container may be asleep or gone; then nothing runs. */ } finally {
    clearTimeout(timer);
  }
}
/** What people read when a recording fails, by the recorder's reason (a note says where: server/content-workflow.ts). */
export const recordFailures: Record<string, string> = {
  DEMO_STEP: "A step of the recording couldn't find what it points at on the page.",
  DEMO_PAGE: "A page of the app didn't open.",
  DEMO_BLOCKED: "The recording was stopped: it may only open public https pages of the site it starts on.",
  DEMO_LATE: "The steps take longer than the words said over them, so the picture would trail the voice.",
  DEMO_TIMEOUT: "Recording the app took too long. Try again.",
  DEMO_LOST: "The recorder restarted while recording the app. Try again.",
  DEMO_INVALID: "The recorder refused these steps. Open the video, check them and save it again.",
  DEMO_FAILED: "The app couldn't be recorded. Try again.",
  DEMO_UNAVAILABLE: "The recorder didn't answer. Try again in a few minutes.",
};

/** Lets a session's recorder go once the session has no more jobs for it (best effort: it lets itself go after a few minutes anyway). */
export async function endSession(e: Env, slot: number) {
  if (!e.DEMO_RECORDER) return;
  await container(e, slot).fetch("http://recorder/session", { method: "DELETE" }).then((r) => r.body?.cancel(), () => {});
}
/** What a page shows, as the recorder read it (recorder/record.cjs pageOutline): the page's own words, so data, never instructions. */
export type PageOutline = {
  path: string; title: string; headings: string[]; buttons: { text: string }[]; links: { text: string; to: string }[];
  fields: { label: string; kind: string }[]; text: string;
};
/** What a site says of its own look (recorder/record.cjs siteBrand): its name, its colour, and its icon as a PNG (base64). */
export type SiteBrand = { name: string; color: string; logo: string | null };
/** A look at a site, or a rehearsal of written steps on it: the two jobs of writing a demo, on one recorder (`session`). */
export type SessionPayload = { id: string; session: string; operation: "inspect" | "rehearse"; url: string; width: number; height: number; scale: number; seconds?: number; scenes?: RecordPayload["scenes"] };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * Runs a session's job while the person waits (writing a demo's draft): handed to the session's recorder (`slot`),
 * else a free one, and asked about every two seconds until it ends or `ms` pass. The recorder is kept for the
 * session's next job (`keep`), or let go.
 */
export async function sessionJob(e: Env, payload: SessionPayload, slot: number | null, ms: number, keep: boolean): Promise<{ slot: number; status: RecordStatus & { meta?: any } }> {
  if (!e.DEMO_RECORDER) throw new Error("DEMO_UNAVAILABLE");
  const until = Date.now() + ms;
  let held: number | null = null;
  try {
    // A recorder that is starting, or still letting go of its last job, is asked again.
    while (held === null) {
      for (let n = 0; n < RECORDERS && held === null; n++) {
        const at = slot ?? (hashSlot(payload.id) + n) % RECORDERS;
        const r = await container(e, at).fetch("http://recorder/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).catch(() => null);
        if (r?.ok) held = at;
        else await r?.body?.cancel().catch(() => {});
        if (slot !== null) break;
      }
      if (held === null) {
        if (Date.now() > until - 4000) throw new Error("DEMO_UNAVAILABLE");
        await pause(2500);
      }
    }
    for (;;) {
      const status = await recordingStatus(e, held, payload.id);
      if (status.status !== "running") return { slot: held, status };
      if (Date.now() > until) throw new Error("DEMO_TIMEOUT");
      await pause(2000);
    }
  } finally {
    if (held !== null) await container(e, held).fetch(`http://recorder/jobs/${payload.id}${keep ? "?keep=1" : ""}`, { method: "DELETE" }).then((r) => r.body?.cancel(), () => {});
  }
}
