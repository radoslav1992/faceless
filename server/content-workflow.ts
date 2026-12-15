import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { DbUser, Env } from "./types";
import { MB, now, uid } from "./types";
import { withDefaults, siteUrl } from "./config";
import { json } from "./db";
import { safeEqual, token } from "./security";
import { extOf, head, imageInfo, mediaKey, serveObject, storedDuration, storeStream } from "./storage";
import { keepSeriesCharacter, seriesCharacter } from "./characters";
import { fetchOutput } from "./providers/http";
import { canFallBack, clipModelFor, falResult, falStatus, referenceModel, submitFal, submitFalLipSync, submitFalAdShot, submitFalOneShot, submitFalShot, type FalTicket, type Reference } from "./providers/fal";
import { isAdmin } from "./auth";
import { forcedAlignment, speak, speakDialogue, wav } from "./providers/elevenlabs";
import { avatarVideoStatus, heygenClipRequest, heygenClipStatus, heygenRetry, submitAvatarVideo, submitHeyGenClip } from "./providers/heygen";
import { avatarFor, forgetHeyGenVideo } from "./avatars";
import { releaseRender, renderFailures, renderFile, renderStatus, submitRender } from "./renderer";
import { planRender, sceneOnScreen, type Media, type Plan, type PlanContext } from "./render-plan";
import { knownIcons } from "./graphic-icons";
import { graphicIcons } from "../shared/graphics";
import { failAsset } from "./media";
import { claimSpeech, mayHaveSpeech, storedTranscript, transcribe } from "./speech";
import { momentsAfterSpeech } from "./highlights";
import { downloadImport, importFailure } from "./imports";
import { narrationContext } from "./story";
import { runEpisode, videoReady, videoFailed } from "./series";
import { LONG_VIDEO_SECONDS, SPEECH_MAX_SECONDS, speechSpans } from "../shared/speech";
import {
  isFilm, isHighlight, narrationCurrent, pendingMedia, pictureSheets, presenterKey, presenterNeeded, referencedAssets, referencedLibrary, specSchema, trackKey,
  type HighlightSpec, type PendingMedia, type Spec, type StorySpec,
} from "../shared/formats";
import { PRESENTER_ENGINES } from "../shared/presenter";
import { CLIP_SECONDS, type ClipModel } from "../shared/credits";
import { oneShotSeconds, type AdModel } from "../shared/ad";
import { DEMO_FRAME, DEMO_LATE_SECONDS, DEMO_LOGO_BYTES, demoCardScenes, demoStepNames, demoStepPayload } from "../shared/demo";
import { recordFailures, recordingFile, recordingStatus, releaseRecording, submitRecording, type RecordPayload } from "./recorder";
import { trackSchema, type Track } from "../shared/track";
import { FPS, narrationKey, narrationVoice, placeKey, storyScript, storySegments, storyTiming, textWords, voiceRuns, voicedScript } from "../shared/story";
import { LIP_SYNC_MIN_SECONDS, TAKE_HEARD, takeKey, takeOf, voiceSampleText, VOICE_SAMPLE_SECONDS } from "../shared/drama";
import type { CaptionWord } from "../shared/captions";
import { PRODUCT } from "../shared/brand";
import type { RenderPayload, RenderStatus } from "../shared/render";

// A run makes a video ready: the AI pictures and clips it asks for, its AI voice and its presenter speaking it (a clip
// of a long video: where its people are), then the render (the video and its cover). A run of kind "speech" transcribes a long video for credits.
// Paid provider calls are made once: a claim is stored before each call and its ticket right after, so a retried step
// polls the existing job instead of paying again; a claim without a ticket (the answer was lost) fails the run and
// refunds the credits. The same workflow checks uploads (`inspectId`; videos imported from a link are downloaded first,
// `importId`) and finds the speech in them, and the moments for clips asked for before it was found.

type RunState = {
  token?: string;
  inputs?: string[];
  claims?: Record<string, boolean>;
  tickets?: Record<string, unknown>;
  assets?: Record<string, string>;
  slots?: Record<string, number>;
  jobs?: Record<string, string>;
  /** Where a demo's recording stopped, added to what the owner reads when the run fails. */
  note?: string;
};
const readState = async (e: Env, id: string) => json<RunState>((await e.DB.prepare("SELECT provider FROM runs WHERE id=?").bind(id).first<{ provider: string }>())?.provider, {});
async function patchState(e: Env, id: string, patch: (s: RunState) => void) {
  const s = await readState(e, id);
  patch(s);
  await e.DB.prepare("UPDATE runs SET provider=?,updated_at=? WHERE id=?").bind(JSON.stringify(s), now(), id).run();
  return s;
}
/** A capability link for one stored file, valid while the run works (the renderer and fal fetch these). */
async function inputUrl(e: Env, runId: string, key: string) {
  const s = await patchState(e, runId, (s) => {
    s.inputs ||= [];
    if (!s.inputs.includes(key)) s.inputs.push(key);
  });
  return `${siteUrl(e)}/api/render-inputs/${runId}/${s.inputs!.indexOf(key)}?token=${s.token}`;
}

/** What people read when a video fails, by the reason's code. */
export const failureMessages: Record<string, string> = {
  ...renderFailures,
  ...recordFailures,
  GENERATION_REJECTED: "An AI picture or clip was refused by the content filter. Describe it differently.",
  GENERATION_UNAVAILABLE: "AI pictures are temporarily unavailable. Try again later.",
  GENERATION_TIMEOUT: "An AI picture or clip took too long. Try again.",
  GENERATION_UNCERTAIN: "We lost track of an AI picture request. Try again.",
  VOICE_UNAVAILABLE: "AI voices are temporarily unavailable. Try again later.",
  VOICE_FAILED: "The voice couldn't be recorded. Try again.",
  AVATAR_UNAVAILABLE: "On-screen presenters are temporarily unavailable. Try again later, or remove the presenter.",
  AVATAR_BUSY: "The presenter service is busy. Try again in a few minutes.",
  AVATAR_FAILED: "The presenter's video couldn't be made. Try again.",
  AVATAR_REJECTED: "The presenter's video was refused by the provider's content rules. Change the words and try again.",
  AVATAR_UNCERTAIN: "We lost track of the presenter's video. Try again.",
  AVATAR_TIMEOUT: "The presenter's video took too long. Try again.",
  AVATAR_GONE: "This presenter is no longer available. Choose another one.",
  VIDEO_INVALID: "This video's settings aren't valid any more. Open it and save it again.",
  STORAGE_FULL: "Your storage is full, so this video couldn't be kept. Delete some files or videos, or upgrade your plan, then try again.",
};
export const FAILED = "This video couldn't be made. Please try again.";
/** Fails a run exactly once (the trigger refunds its credits) and tells its video why. */
export async function failRun(e: Env, id: string, code = "INTERNAL") {
  const run = await e.DB.prepare("SELECT video_id,credits,status FROM runs WHERE id=?").bind(id).first<any>();
  if (!run || !["queued", "running"].includes(run.status)) return;
  // Where a demo's recording stopped (recordDemo): scene and step numbers and the step's kind, never a page's words.
  const note = (await readState(e, id)).note;
  const message = `${failureMessages[code] || FAILED}${note ? ` ${note}` : ""}${run.credits > 0 ? " Your credits were refunded." : ""}`;
  await e.DB.batch([
    e.DB.prepare("UPDATE runs SET status='failed',phase='failed',error=?,updated_at=? WHERE id=? AND status IN ('queued','running')").bind(/^[A-Z_]{2,40}$/.test(code) ? code : "INTERNAL", now(), id),
    ...(run.video_id ? [e.DB.prepare("UPDATE videos SET render_status='failed',render_error=?,updated_at=? WHERE id=? AND render_status IN ('queued','running')").bind(message, now(), run.video_id)] : []),
  ]);
  if (run.video_id) await videoFailed(e, run.video_id).catch((error) => console.error("Failure notice failed", { videoId: run.video_id, error: (error as Error)?.name }));
}

/**
 * Records a file the run has just stored (`insert`, into media_assets). When the owner's storage is full (the plan's
 * bytes or 5,000 files: the triggers refuse the record with STORAGE_FULL), nothing would ever delete the stored file, so
 * it is deleted at once and the run stops with that code: the owner is told to make room, and the credits come back.
 */
async function recordFile(e: Env, key: string, insert: D1PreparedStatement) {
  try {
    await insert.run();
  } catch (error) {
    if (!String((error as Error)?.message ?? error).includes("STORAGE_FULL")) throw error;
    await e.MEDIA.delete(key).catch((failure) => console.error("Unrecorded file not deleted", { error: (failure as Error)?.name }));
    throw new Error("STORAGE_FULL");
  }
}

const once = { retries: { limit: 0, delay: "1 second" as const }, timeout: "10 minutes" as const };
const safe = { retries: { limit: 2, delay: "10 seconds" as const }, timeout: "5 minutes" as const };
/** Finding moments reads a long transcript in parallel parts (a minute or two); one more try if it fails outright. */
const momentsStep = { retries: { limit: 1, delay: "30 seconds" as const }, timeout: "6 minutes" as const };

type Job = { runId?: string; inspectId?: string; importId?: string; episode?: { seriesId: string; slot: number; first?: boolean } };
export class ContentGeneration extends WorkflowEntrypoint<Env, Job> {
  async run(event: WorkflowEvent<Job>, step: WorkflowStep) {
    const e = withDefaults(this.env);
    if (event.payload.inspectId) return inspectUpload(e, step, event.payload.inspectId);
    if (event.payload.importId) return importVideo(e, step, event.payload.importId);
    // A series' episode: written (the text model, slow) and created once; the video's own run makes it.
    if (event.payload.episode) {
      const { seriesId, slot } = event.payload.episode;
      await step.do("episode", { retries: { limit: 2, delay: "30 seconds" }, timeout: "5 minutes" }, () => runEpisode(e, seriesId, slot));
      return;
    }
    const id = event.payload.runId!;
    const run = await step.do("load", async () => {
      const r = await e.DB.prepare("SELECT * FROM runs WHERE id=? AND status IN ('queued','running')").bind(id).first<any>();
      if (!r) return null;
      await e.DB.batch([
        e.DB.prepare("UPDATE runs SET status='running',updated_at=? WHERE id=?").bind(now(), id),
        ...(r.video_id ? [e.DB.prepare("UPDATE videos SET render_status='running',updated_at=? WHERE id=? AND render_status='queued'").bind(now(), r.video_id)] : []),
      ]);
      await patchState(e, id, (s) => { s.token ||= token(); s.jobs ||= { compose: uid() }; });
      return { id: r.id as string, user_id: r.user_id as string, video_id: r.video_id as string, kind: r.kind as string, payload: json<any>(r.payload, {}) };
    });
    if (!run) return;
    const phase = (value: string) => e.DB.prepare("UPDATE runs SET phase=?,updated_at=? WHERE id=?").bind(value, now(), id).run();
    try {
      if (run.kind === "speech") await findSpeech(e, step, String(run.payload.assetId), true);
      else await makeVideo(e, step, run, phase);
      await step.do("complete", async () => {
        await e.DB.prepare("UPDATE runs SET status='completed',phase='done',updated_at=? WHERE id=? AND status='running'").bind(now(), id).run();
      });
      // The clips asked for once the speech was found (free; never a reason to fail the paid transcription).
      if (run.kind === "speech") await step.do("moments", momentsStep, () => momentsAfterSpeech(e, String(run.payload.assetId)));
      // Scheduling on the series' channels and the "it's ready" e-mail: never a reason to fail the made video.
      else await step.do("ready", safe, () => videoReady(e, run.video_id));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const code = /^[A-Z][A-Z_]{2,40}$/.test(message) ? message : "INTERNAL";
      console.error("Run failed", { runId: id, code });
      await step.do("stop-renders", async () => {
        const s = await readState(e, id);
        for (const [name, job] of Object.entries(s.jobs || {})) if (s.slots?.[name] !== undefined) await (name === "record" ? releaseRecording : releaseRender)(e, s.slots[name], job);
      });
      // HeyGen's copies of the presenter video and the HeyGen Video clips this run asked for (made or not) are deleted.
      await step.do("stop-presenter", async () => {
        for (const [name, ticket] of Object.entries((await readState(e, id)).tickets || {})) {
          const job = name === "presenter" && typeof ticket === "string" ? ticket : heygenJob(ticket);
          if (job) await forgetHeyGenVideo(e, job);
        }
      });
      await step.do("fail", () => failRun(e, id, code));
    }
  }
}

type Phase = (value: string) => Promise<unknown>;
type RunInfo = { id: string; user_id: string; video_id: string; kind: string; payload: any };
/** A picture or clip being made: a fal request, or a HeyGen Video job (a clip with that model). */
type MediaTicket = FalTicket | { heygen: string };
/** The HeyGen Video job of a stored ticket, if it is one. */
const heygenJob = (ticket: unknown) => (typeof (ticket as any)?.heygen === "string" ? (ticket as { heygen: string }).heygen : null);

/**
 * One AI picture or clip, paid once; returns the stored asset's ID. A clip `from` a picture gets that picture's
 * capability link (read when it is submitted) and is `seconds` long, made at its `quality`; a picture is drawn from the
 * `references` (read then too) when there are any, with the fallback models when `fallback` (refused again at once
 * when they are the models that refused it).
 */
async function generateMedia(
  e: Env, step: WorkflowStep, run: RunInfo, name: string, m: PendingMedia, phase: Phase, from?: () => Promise<string>, references?: () => Promise<Reference[]>,
  fallback = false, instead?: ClipModel,
) {
  const kind = m.kind;
  const ticket: MediaTicket = await step.do(`${name}-submit`, once, async () => {
    const s = await readState(e, run.id);
    if (s.tickets?.[name]) return s.tickets[name] as MediaTicket;
    if (s.claims?.[name]) throw new Error("GENERATION_UNCERTAIN");
    const image = from ? await from() : undefined;
    const refs = references ? await references() : [];
    // A film's shot is said in a voice like its speaker's: the sample of it made for this video (voiceSample).
    const voice = m.acted ? await voiceSampleUrl(e, run, m.acted.voiceId) : undefined;
    // A shot that shows one of the cast goes to the video model with the cast's sheet, so they keep their faces and clothes.
    const sheet = m.acted || m.cutaway ? await castSheetUrl(e, run, m) : undefined;
    // A cutaway is as long as its scene is on screen (the model bills by the second), now that the voice is recorded.
    const length = m.cutaway ? await clipLength(e, run, m, 2) : 0;
    if (fallback && !canFallBack(e, refs.length > 0)) throw new Error("GENERATION_REJECTED");
    // A model chosen for the scene counts only when its owner is an administrator who may choose it.
    // An ad's shot has no model to choose, unless its ad's model is one of the clip models (HeyGen Video 1).
    const clipModel = kind === "clip" && !m.lipSync && !m.acted && !m.cutaway && (!m.product || m.fixedModel) ? instead ?? m.fixedModel ?? await sceneClipModel(e, run, m) : undefined;
    await patchState(e, run.id, (s) => { (s.claims ||= {})[name] = true; });
    await phase(kind === "clip" ? "clip" : "images");
    // A talking scene: its picture, lip-synced to its stretch of the voice (made before this, shared/drama.ts).
    // HeyGen Video makes a clip from the scene's picture (the Idempotency-Key finds a resent request's job).
    // A film's shot: its picture played and its line said by the video model (shared/drama.ts).
    const t: MediaTicket = m.acted && voice
      ? await submitFalShot(e, { image: image ?? await sourcePicture(e, run, m), prompt: m.prompt, seconds: m.acted.seconds, voice, sheet })
      // A film's cutaway: its picture brought to life without speech, by the same model as the shots around it.
      : m.cutaway
      ? await submitFalShot(e, { image: image ?? await sourcePicture(e, run, m), prompt: m.prompt, seconds: length, sheet })
      // An ad in one shot: the whole ad from the photos of the product, as long as the voice recorded before it.
      : m.oneShot
      ? await submitFalOneShot(e, { prompt: m.prompt, ...(await oneShotPlan(e, run, m.oneShot)), photos: refs.map((r) => r.url) })
      // An ad's shot: its picture filmed with the photos of the product (shared/ad.ts), which `references` gives.
      : m.product && kind === "clip" && !clipModel
      ? await submitFalAdShot(e, { image: image ?? await sourcePicture(e, run, m), prompt: m.prompt, seconds: m.seconds ?? CLIP_SECONDS, photos: refs.map((r) => r.url), name: await productName(e, run) })
      : m.lipSync
      ? await submitFalLipSync(e, image ?? await sourcePicture(e, run, m), await lineAudio(e, run, m))
      : clipModel === "heygen-video-1" && image
      ? { heygen: await submitHeyGenClip(e, `${run.id}-${name}`, heygenClipRequest(m.prompt, image, await clipLength(e, run, m), m.quality, !!m.product)) }
      : await submitFal(e, kind, m.prompt, { image, seconds: m.seconds, clipQuality: m.quality, clipModel, references: refs.length ? refs : undefined, fallback, audio: m.audio });
    await patchState(e, run.id, (s) => { (s.tickets ||= {})[name] = t; });
    return t;
  });
  const job = heygenJob(ticket);
  const status = async () => (job ? ((await heygenClipStatus(e, job)).done ? "done" : "pending") : falStatus(e, ticket as FalTicket));
  let done = false;
  for (let i = 0; i < 150 && !done; i++) {
    done = (await step.do(`${name}-status-${i}`, { retries: { limit: 2, delay: "10 seconds" }, timeout: "1 minute" }, status)) === "done";
    if (!done) await step.sleep(`${name}-wait-${i}`, kind === "image" ? "4 seconds" : "10 seconds");
  }
  if (!done) throw new Error("GENERATION_TIMEOUT");
  const saved = await step.do(`${name}-save`, safe, async () => {
    const s = await readState(e, run.id);
    const existing = s.assets?.[name] && await e.DB.prepare("SELECT id FROM media_assets WHERE id=? AND status='ready'").bind(s.assets[name]).first();
    if (existing) return s.assets![name];
    // HeyGen's download link is signed: asked for afresh, so a later retry gets one that still works (a few tries when
    // HeyGen can't answer for now: the clip is made and paid, so it is never given up for a passing problem).
    let fresh = job ? await heygenClipStatus(e, job) : null;
    for (let i = 0; fresh && !fresh.done && fresh.transient && i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, heygenRetry.ms));
      fresh = await heygenClipStatus(e, job!);
    }
    if (fresh && !fresh.done) throw new Error(fresh.transient ? "GENERATION_STATUS" : "GENERATION_FAILED");
    const url = fresh?.done ? fresh.url : await falResult(e, kind, ticket as FalTicket);
    const assetId = s.assets?.[name] || uid();
    await patchState(e, run.id, (s) => { (s.assets ||= {})[name] = assetId; });
    const mime = kind === "image" ? "image/jpeg" : "video/mp4";
    const key = mediaKey(run.user_id, assetId, kind === "image" ? "jpg" : "mp4");
    const bytes = await storeStream(e, key, await fetchOutput(url, AbortSignal.timeout(180000)), kind === "image" ? 30 * MB : 150 * MB, mime);
    let width = 0, height = 0, duration = 0, actual = mime;
    if (kind === "image") {
      const info = imageInfo((await head(e, key)) || new Uint8Array());
      if (!info) throw new Error("GENERATION_FAILED");
      ({ width, height } = info);
      actual = info.mime;
    } else {
      duration = (await storedDuration(e, key, bytes)) ?? 5;
    }
    await recordFile(e, key, e.DB.prepare(
      "INSERT OR REPLACE INTO media_assets(id,user_id,video_id,kind,name,object_key,mime,bytes,duration,width,height,status,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'ready',?,?,?)",
    ).bind(assetId, run.user_id, run.video_id, kind === "clip" ? "ai_clip" : "ai_image", `AI ${kind === "clip" ? "clip" : "picture"}: ${m.prompt}`.slice(0, 160), key, actual, bytes, duration, width, height,
      JSON.stringify({ prompt: m.prompt.slice(0, 400), ai: true, ...(m.sheet && { sheet: m.sheet }), ...((m.acted || m.cutaway) && { shot: true }), ...(instead && { clipModel: instead, fallback: true }) }), now(), now()));
    return assetId;
  });
  // Ours is saved: HeyGen's copy goes (retried hourly while HeyGen can't be reached).
  if (job) await step.do(`${name}-forget`, safe, () => forgetHeyGenVideo(e, job));
  return saved;
}

/**
 * A demo's recording (shared/demo.ts), made once; returns the stored file's ID. The recorder (server/recorder.ts)
 * opens the app and runs each scene's steps at the second its words start on the voice's clock, the same clock the
 * render lays the scenes on, and answers with a file as long as the video. A step that finds nothing, a page that
 * does not open and steps that outlast their words stop the run, with a note saying where.
 */
async function recordDemo(e: Env, step: WorkflowStep, run: RunInfo, name: string, phase: Phase) {
  const { plan, logoKey }: { plan: RecordPayload; logoKey: string | null } = await step.do(`${name}-plan`, async () => {
    const spec = await loadSpec(e, run.video_id);
    if (isHighlight(spec) || !spec.demo) throw new Error("VIDEO_INVALID");
    const narration = await narrationContext(e, run.user_id, spec);
    const timing = storyTiming(spec.scenes, narration.words, Math.min(180, narration.duration), narration.cuts);
    const s = await patchState(e, run.id, (s) => { (s.jobs ||= {}).record ||= uid(); });
    const at = (n: number) => Math.round((timing.scenes[n].startFrame / FPS) * 1000) / 1000;
    // Its title cards lie over its first and last scenes, from and until the second those scenes start; nothing is
    // done on the page under them.
    const cards = spec.demo.cards, shown = demoCardScenes(cards, timing.scenes.length), last = timing.scenes.length - 1;
    const logo = cards?.logo && (shown.intro || shown.outro)
      ? await e.DB.prepare("SELECT object_key FROM media_assets WHERE id=? AND user_id=? AND status='ready' AND bytes<=?").bind(cards.logo, run.user_id, DEMO_LOGO_BYTES).first<{ object_key: string }>() : null;
    return {
      logoKey: logo?.object_key ?? null,
      plan: {
        id: s.jobs!.record, operation: "record" as const, url: spec.demo.url, ...DEMO_FRAME,
        // A moment longer than the video, so the render never has to start the recording again from its beginning.
        seconds: Math.round((timing.frames / FPS + 0.3) * 100) / 100,
        scenes: timing.scenes.map((t, n) => ({ at: at(n), steps: (shown.intro && n === 0) || (shown.outro && n === last) ? [] : (spec.scenes[t.index].steps ?? []).map(demoStepPayload) })),
        ...(cards && (shown.intro || shown.outro) && {
          cards: {
            color: cards.color,
            ...(shown.intro && { intro: { title: cards.intro!.title, line: cards.intro!.line, until: Math.max(1, at(1)) } }),
            ...(shown.outro && { outro: { title: cards.outro!.title, line: cards.outro!.line, from: at(last) } }),
          },
        }),
      },
    };
  });
  /** The job with its cards' logo, read when it is handed over (a picture is more than a step may keep). */
  const withLogo = async (): Promise<RecordPayload> => {
    const file = logoKey && plan.cards ? await e.MEDIA.get(logoKey) : null;
    if (!file || !plan.cards) return plan;
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { ...plan, cards: { ...plan.cards, logo: `data:${file.httpMetadata?.contentType || "image/png"};base64,${btoa(binary)}` } };
  };
  /** Says where the recording stopped, for the owner: numbers and the step's kind only. */
  const stopped = async (code: string, note: string): Promise<never> => {
    await step.do(`${name}-note`, async () => { await patchState(e, run.id, (s) => { s.note = note; }); });
    throw new Error(code);
  };
  // Up to ~20 minutes: a recording takes as long as the video, plus loading the page, the edit and a free recorder.
  let duration = 0;
  for (let i = 0; i < 150 && !duration; i++) {
    const status = await step.do(`${name}-record-${i}`, { retries: { limit: 2, delay: "10 seconds" }, timeout: "2 minutes" }, async () => {
      await phase("recording");
      const s = await readState(e, run.id);
      let slot = s.slots?.record ?? null;
      if (slot === null || !s.claims?.["record-accepted"]) {
        slot = await submitRecording(e, await withLogo(), slot, (n) => patchState(e, run.id, (st) => { (st.slots ||= {}).record = n; }).then(() => undefined));
        if (slot === null) return { status: "running" as const };
        await patchState(e, run.id, (st) => { (st.claims ||= {})["record-accepted"] = true; });
      }
      return recordingStatus(e, slot, plan.id);
    });
    if (status.status === "completed") {
      const late = Number(status.meta?.late) || 0, scene = Number(status.meta?.lateScene);
      if (late > DEMO_LATE_SECONDS * 1000)
        await stopped("DEMO_LATE", `The steps of scene ${(Number.isInteger(scene) && scene >= 0 ? scene : 0) + 1} ran ${(late / 1000).toFixed(1)} seconds over: give that scene more words, or move steps to the next one.`);
      duration = status.duration || plan.seconds;
    } else if (status.status === "failed") {
      const code = typeof status.error === "string" && /^DEMO_[A-Z_]+$/.test(status.error) ? status.error : "DEMO_FAILED";
      const n = Number(status.meta?.scene), k = Number(status.meta?.step);
      const did = Number.isInteger(n) && Number.isInteger(k) ? plan.scenes[n]?.steps[k] : undefined;
      console.error("Recording failed", { runId: run.id, code, scene: Number.isInteger(n) ? n : null, step: Number.isInteger(k) ? k : null });
      await stopped(code, did ? `It stopped at scene ${n + 1}, step ${k + 1} (${demoStepNames[did.do].toLowerCase()}).` : Number.isInteger(n) && k === -1 ? "The app's first page didn't open." : "");
    } else await step.sleep(`${name}-wait-${i}`, "8 seconds");
  }
  if (!duration) throw new Error("DEMO_TIMEOUT");
  const saved = await step.do(`${name}-save`, safe, async () => {
    const s = await readState(e, run.id);
    const existing = s.assets?.[name] && await e.DB.prepare("SELECT id FROM media_assets WHERE id=? AND status='ready'").bind(s.assets[name]).first();
    if (existing) return s.assets![name];
    const assetId = s.assets?.[name] || uid();
    await patchState(e, run.id, (st) => { (st.assets ||= {})[name] = assetId; });
    const key = mediaKey(run.user_id, assetId, "mp4");
    const bytes = await storeStream(e, key, await recordingFile(e, s.slots!.record, plan.id), 400 * MB, "video/mp4");
    // Kept as a clip made for the video (the kinds a file can have); `demo` says it is a recording, not an AI clip.
    await recordFile(e, key, e.DB.prepare(
      "INSERT OR REPLACE INTO media_assets(id,user_id,video_id,kind,name,object_key,mime,bytes,duration,width,height,status,meta,created_at,updated_at) VALUES (?,?,?,'ai_clip',?,?,'video/mp4',?,?,?,?,'ready','{\"demo\":true}',?,?)",
    ).bind(assetId, run.user_id, run.video_id, `Recording of ${new URL(plan.url).hostname}`.slice(0, 160), key, bytes, duration, plan.width, plan.height, now(), now()));
    return assetId;
  });
  await step.do(`${name}-release`, async () => {
    const s = await readState(e, run.id);
    if (s.slots?.record !== undefined) await releaseRecording(e, s.slots.record, plan.id);
  });
  return saved;
}

/** Writes a value into the stored spec (the video may have been edited meanwhile only by this run). */
async function updateSpec(e: Env, videoId: string, change: (spec: any) => void) {
  const row = await e.DB.prepare("SELECT spec FROM videos WHERE id=?").bind(videoId).first<{ spec: string }>();
  const spec = json<any>(row?.spec, null);
  if (!spec) throw new Error("VIDEO_INVALID");
  change(spec);
  await e.DB.prepare("UPDATE videos SET spec=?,updated_at=? WHERE id=?").bind(JSON.stringify(spec), now(), videoId).run();
}
async function loadSpec(e: Env, videoId: string): Promise<Spec> {
  const row = await e.DB.prepare("SELECT spec FROM videos WHERE id=?").bind(videoId).first<{ spec: string }>();
  const parsed = specSchema.safeParse(json(row?.spec, null));
  if (!row || !parsed.success) throw new Error("VIDEO_INVALID");
  return parsed.data;
}

async function makeVideo(e: Env, step: WorkflowStep, run: RunInfo, phase: Phase) {
  const videoId = run.video_id;
  const first = await step.do("spec", () => loadSpec(e, videoId));
  // A clip of a long video: where its people are (once per moment), then the render.
  if (isHighlight(first)) {
    if (needsTracking(first)) await trackMoment(e, step, run, first, phase);
    return renderAndSave(e, step, run, phase);
  }
  // AI pictures and clips the video asks for (clips are made from their pictures), the pictures drawn from the video's
  // reference sheets, made before them.
  const pending = pendingMedia(first);
  const sheets = pending.some((m) => m.kind === "image") ? await makeSheets(e, step, run, first, phase) : { places: {}, scenes: {} };
  // A film's shots are said in voices like their speakers': a short sample of each, made once and kept with the video.
  const voices = [...new Set(pending.flatMap((m) => (m.acted ? [m.acted.voiceId] : [])))];
  for (const [n, voiceId] of voices.entries()) await step.do(`voice-sample-${n}`, once, () => voiceSample(e, run, first, voiceId));
  const make = async (which: (m: PendingMedia, i: number) => boolean) => {
    for (let i = 0; i < pending.length; i++) {
      const m = pending[i];
      if (!which(m, i)) continue;
      // A film's shot comes with its take: where its line is in the clip, and when each word is said.
      const shot = m.acted ? await makeTake(e, step, run, `ai-${i}`, m, phase) : null;
      const assetId = shot ? shot.assetId : m.kind === "image"
        // An ad's pictures are drawn from the photos of its product; any other from the video's reference sheets.
        ? await drawPicture(e, step, run, `ai-${i}`, m, phase, () => (m.product ? productPhotos(e, run, first) : m.people ? peoplePhotos(e, run, first) : referencePictures(e, run, sheets, first.scenes[m.path[1] as number]?.place)))
        // A demo's recording: the app, recorded by the recorder on the voice's clock.
        : m.demo ? await recordDemo(e, step, run, `ai-${i}`, phase)
        // An ad in one shot is filmed from the photos alone.
        : m.oneShot ? await generateMedia(e, step, run, `ai-${i}`, m, phase, undefined, () => productPhotos(e, run, first))
        // An ad's shot is filmed from its picture with the same photos.
        : m.product && !m.fixedModel ? await generateMedia(e, step, run, `ai-${i}`, m, phase, () => sourcePicture(e, run, m), () => productPhotos(e, run, first))
        : m.lipSync || m.cutaway ? await generateMedia(e, step, run, `ai-${i}`, m, phase, () => sourcePicture(e, run, m))
          : await makeClip(e, step, run, `ai-${i}`, m, phase, models.get(i)!, m.from ? () => sourcePicture(e, run, m) : undefined);
      await step.do(`ai-${i}-apply`, async () => updateSpec(e, videoId, (spec) => {
        // An ad's one shot is the video's background clip.
        if (m.oneShot) { spec.backdrop = { assetId }; return; }
        // So is a demo's recording, kept with what it was made from.
        if (m.demo) { spec.backdrop = { assetId }; spec.demo = { ...spec.demo, recorded: m.demo }; return; }
        let target = spec;
        for (const part of m.path) target = target[part];
        target[m.key] = assetId;
        if (shot) target.take = shot.take;
      }));
    }
  };
  // Each clip's model, settled once. HeyGen Video clips wait for the voice: each is asked for the time its scene is on
  // the voice's clock (HeyGen bills by the second). Every other clip is made before it, like the pictures: one refused
  // stops the run before the voice is paid for.
  const models = new Map<number, ClipModel>();
  for (const [i, m] of pending.entries()) if (m.kind === "clip" && !m.lipSync && !m.acted && !m.cutaway && (!m.product || m.fixedModel)) models.set(i, m.fixedModel ?? await step.do(`ai-${i}-model`, () => sceneClipModel(e, run, m)));
  // A lip-synced clip is made from its scene's stretch of the voice, so after it too (it has no model to choose); so
  // is a film's cutaway, asked for as long as its scene is on the voice's clock.
  // So is an ad's one shot, asked for as long as the voice.
  // So is a demo's recording: its steps run on the voice's clock.
  const afterVoice = (m: PendingMedia, i: number) => m.kind === "clip" && (!!m.oneShot || !!m.demo || (!!m.from && (!!m.lipSync || !!m.cutaway || models.get(i) === "heygen-video-1")));
  await make((m, i) => !afterVoice(m, i));
  // A film records no narration: its shots say their own lines.
  if (first.narration.kind === "voice" && !narrationCurrent(first) && !isFilm(first)) await makeNarration(e, step, run, first, phase);
  await make(afterVoice);
  // The presenter speaking the recorded voice, after it.
  if (first.presenter) {
    const voiced = await step.do("spec-voiced", () => loadSpec(e, videoId)) as StorySpec;
    if (presenterNeeded(voiced)) await makePresenter(e, step, run, voiced, phase);
  }
  await renderAndSave(e, step, run, phase);
}

/**
 * The presenter's video (HeyGen), paid once: the avatar lip-synced to the whole recorded voice (a capability link
 * HeyGen reads), so the render can cut it into any scenes and keep it in time. Saved as an AI clip of the video's; then
 * HeyGen's copy is deleted. HeyGen takes a few minutes per minute of voice: it is waited for up to 50 minutes.
 */
async function makePresenter(e: Env, step: WorkflowStep, run: RunInfo, spec: StorySpec, phase: Phase) {
  const p = spec.presenter!, voiceAssetId = spec.generated?.voiceAssetId;
  if (!voiceAssetId) throw new Error("VOICE_FAILED");
  const job = await step.do("presenter-submit", once, async () => {
    const s = await readState(e, run.id);
    if (typeof s.tickets?.presenter === "string") return s.tickets.presenter;
    if (s.claims?.presenter) throw new Error("AVATAR_UNCERTAIN");
    // A hidden avatar still speaks for the videos that have it; a deleted one (or a quality it lost) cannot.
    const avatar = await avatarFor(e, p.avatarId);
    if (!avatar || !avatar.qualities.includes(p.quality)) throw new Error("AVATAR_GONE");
    const voice = await e.DB.prepare("SELECT object_key FROM media_assets WHERE id=? AND user_id=? AND status='ready'").bind(voiceAssetId, run.user_id).first<{ object_key: string }>();
    if (!voice) throw new Error("VOICE_FAILED");
    const audio = await inputUrl(e, run.id, voice.object_key);
    await patchState(e, run.id, (s) => { (s.claims ||= {}).presenter = true; });
    await phase("presenter");
    const videoId = await submitAvatarVideo(e, `${run.id}-presenter`, avatar.lookId, PRESENTER_ENGINES[p.quality], audio);
    await patchState(e, run.id, (s) => { (s.tickets ||= {}).presenter = videoId; });
    return videoId;
  });
  let url = "";
  for (let i = 0; i < 150 && !url; i++) {
    const status = await step.do(`presenter-status-${i}`, { retries: { limit: 2, delay: "10 seconds" }, timeout: "1 minute" }, () => avatarVideoStatus(e, job));
    if (status.done) url = status.url;
    else await step.sleep(`presenter-wait-${i}`, "20 seconds");
  }
  if (!url) throw new Error("AVATAR_TIMEOUT");
  const assetId = await step.do("presenter-save", safe, async () => {
    const s = await readState(e, run.id);
    const existing = s.assets?.presenter && await e.DB.prepare("SELECT id FROM media_assets WHERE id=? AND status='ready'").bind(s.assets.presenter).first();
    if (existing) return s.assets!.presenter;
    // A fresh download link when this is tried again later (HeyGen's links expire).
    const fresh = await avatarVideoStatus(e, job).catch(() => null);
    const assetId = s.assets?.presenter || uid();
    await patchState(e, run.id, (st) => { (st.assets ||= {}).presenter = assetId; });
    const key = mediaKey(run.user_id, assetId, "mp4");
    const bytes = await storeStream(e, key, await fetchOutput(fresh?.done ? fresh.url : url, AbortSignal.timeout(240000)), 400 * MB, "video/mp4");
    const duration = (await storedDuration(e, key, bytes)) ?? 0;
    const name = (await avatarFor(e, p.avatarId))?.name || "Presenter";
    await recordFile(e, key, e.DB.prepare(
      "INSERT OR REPLACE INTO media_assets(id,user_id,video_id,kind,name,object_key,mime,bytes,duration,width,height,status,meta,created_at,updated_at) VALUES (?,?,?,'ai_clip',?,?,'video/mp4',?,?,0,0,'ready',?,?,?)",
    ).bind(assetId, run.user_id, run.video_id, `AI presenter: ${name}`.slice(0, 160), key, bytes, duration,
      JSON.stringify({ ai: true, presenter: true, avatarId: p.avatarId, quality: p.quality }), now(), now()));
    return assetId;
  });
  await step.do("presenter-apply", () => updateSpec(e, run.video_id, (s) => {
    s.presented = { key: presenterKey(spec), assetId, voiceAssetId };
  }));
  // Ours is saved: HeyGen's copy goes (retried hourly while HeyGen can't be reached).
  await step.do("presenter-forget", safe, () => forgetHeyGenVideo(e, job));
}

/** The render of the video's final spec, then its files saved and the ones it no longer uses deleted. */
async function renderAndSave(e: Env, step: WorkflowStep, run: RunInfo, phase: Phase) {
  const videoId = run.video_id;
  const spec = await step.do("spec-final", () => loadSpec(e, videoId));
  const ctx = await step.do("resolve", () => resolveContext(e, run, spec));
  // Graphics can show the site's own icons: they are drawn from the library, which must know them here (not in a
  // step: a step's result is remembered, what this isolate knows is not).
  if (spec.format === "highlight" && spec.graphics) await knownIcons(e, graphicIcons(spec.graphics));
  const plan = planRender(spec, ctx);
  const output = await renderJob(e, step, run, plan.compose, phase);
  await step.do("save", safe, async () => {
    await phase("saving");
    const s = await readState(e, run.id);
    const saved = s.assets || {};
    // Files with AI pictures, clips or voices in them carry {"ai":true}, so publishing can disclose them.
    const store = async (name: string, n: number, mime: string, kind: "render" | "cover", label: string, duration = 0) => {
      if (saved[name] && await e.DB.prepare("SELECT 1 FROM media_assets WHERE id=?").bind(saved[name]).first()) return saved[name];
      // The file's ID is kept before it is written, so a retried step writes the same file again, never another one.
      const assetId = saved[name] || uid(), key = mediaKey(run.user_id, assetId, extOf(mime));
      if (!saved[name]) await patchState(e, run.id, (st) => { (st.assets ||= {})[name] = assetId; });
      saved[name] = assetId;
      const bytes = await storeStream(e, key, await renderFile(e, s.slots!.compose, s.jobs!.compose, n), mime === "video/mp4" ? 400 * MB : 20 * MB, mime);
      await recordFile(e, key, e.DB.prepare(
        "INSERT INTO media_assets(id,user_id,video_id,kind,name,object_key,mime,bytes,duration,width,height,status,meta,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'ready',?,?,?)",
      ).bind(assetId, run.user_id, videoId, kind, label, key, mime, bytes, duration, plan.compose.width, plan.compose.height, plan.compose.synthetic ? '{"ai":true}' : "{}", now(), now()));
      return assetId;
    };
    const duration = output.duration || 0;
    const video = await store("video", 0, "video/mp4", "render", "Video", duration);
    const cover = (output.files || 1) > 1 ? await store("cover", 1, "image/jpeg", "cover", "Cover") : null;
    // Files of earlier versions of this video that the new one no longer uses are deleted (R2 cleanup follows).
    const current = await loadSpec(e, videoId);
    const keep = new Set([video, cover, ...referencedAssets(current), isHighlight(current) ? null : current.generated?.voiceAssetId].filter(Boolean) as string[]);
    // The reference sheets the video's pictures are still drawn from stay for its next new picture.
    const sheets = new Set(isHighlight(current) ? [] : pictureSheets(current).map((s) => s.key));
    // So do the samples of the voices a film's shots are said in, for its next new take.
    const sampled = new Set(isHighlight(current) || !isFilm(current) ? [] : pendingVoices(current));
    const owned = (await e.DB.prepare("SELECT id,json_extract(meta,'$.sheet') AS sheet,json_extract(meta,'$.sample') AS sample FROM media_assets WHERE video_id=?").bind(videoId)
      .all<{ id: string; sheet: string | null; sample: string | null }>()).results;
    const stale = owned.filter((r) => !keep.has(r.id) && !(r.sheet && sheets.has(r.sheet)) && !(r.sample && sampled.has(r.sample))).map((r) => r.id);
    // A clip's moment counts as paid for once the run that charged for it has made it: later edits are priced against
    // it (shared/formats.ts specCredits). A free run keeps the moment paid before; a failed run is refunded and records nothing.
    const credits = (await e.DB.prepare("SELECT credits FROM runs WHERE id=?").bind(run.id).first<{ credits: number }>())?.credits ?? 0;
    const paid = isHighlight(current) && credits > 0 ? JSON.stringify({ assetId: current.source.assetId, start: current.source.start, end: current.source.end }) : null;
    await e.DB.batch([
      e.DB.prepare("UPDATE videos SET video_asset=?,cover_asset=?,duration=?,render_status='ready',render_error=NULL,updated_at=? WHERE id=?")
        .bind(video, cover, duration, now(), videoId),
      ...(paid ? [e.DB.prepare("UPDATE videos SET spec=json_set(spec,'$.paid',json(?)) WHERE id=?").bind(paid, videoId)] : []),
      ...stale.map((x) => e.DB.prepare("DELETE FROM media_assets WHERE id=?").bind(x)),
    ]);
  });
  await step.do("release", async () => {
    const s = await readState(e, run.id);
    await releaseRender(e, s.slots!.compose, s.jobs!.compose);
  });
}

/** Whether a clip's layout needs to know where its people are, and they were not measured for its moment yet. */
const needsTracking = (spec: HighlightSpec) =>
  (spec.layout.kind === "follow" || (spec.layout.kind === "split" && spec.layout.auto)) && spec.tracked?.key !== trackKey(spec);
/**
 * Where a clip's people are in its moment: the renderer follows whoever is talking (the path of "Speaker focus": the
 * transcript says when someone speaks, the lips say who) and finds the two people seen most (for "Two speakers"), for
 * free. Kept with the clip (`tracked`); a failure only leaves the picture centred (and the speakers where the layout
 * put them), and the next render tries again.
 */
async function trackMoment(e: Env, step: WorkflowStep, run: RunInfo, spec: HighlightSpec, phase: Phase) {
  const source = await step.do("track-source", async () =>
    e.DB.prepare("SELECT object_key,width,height,duration FROM media_assets WHERE id=? AND user_id=? AND status='ready'").bind(spec.source.assetId, run.user_id).first<any>());
  if (!source) throw new Error("MEDIA_INPUT");
  let track: Track | null = { v: 1, points: [] };
  // A video no wider than the 9:16 frame is never cropped: there is nobody to follow.
  if (source.width > (source.height * 9) / 16 * 1.01) {
    const payload = await step.do("track-payload", async (): Promise<RenderPayload> => {
      const start = Math.min(spec.source.start, Math.max(0, source.duration - 1)), length = Math.max(1, Math.min(spec.source.end, source.duration) - start);
      // Who talks when in the moment, phrase by phrase (with the transcription's speakers when it told them apart): the
      // crop cuts to the face whose lips move with the voice, and never to one that moves as much in the pauses.
      const meta = await e.DB.prepare("SELECT meta FROM media_assets WHERE id=? AND user_id=?").bind(spec.source.assetId, run.user_id).first<{ meta: string | null }>();
      const turns = speechSpans(storedTranscript(meta?.meta ?? null, start, start + length), start, start + length);
      return { id: uid(), operation: "track", url: await inputUrl(e, run.id, source.object_key), start, length, ...(turns.length && { turns }) };
    });
    try {
      await phase("tracking");
      const { slot, result } = await rendererJob(e, step, "track", payload, 150, "8 seconds");
      await step.do("track-release", () => releaseRender(e, slot, payload.id));
      const parsed = trackSchema.safeParse(result.track);
      track = parsed.success ? parsed.data : null;
    } catch (error) {
      console.warn("Speaker not tracked", { runId: run.id, code: error instanceof Error && /^[A-Z_]{3,40}$/.test(error.message) ? error.message : "INTERNAL" });
      track = null;
    }
  }
  if (track) {
    const measured = track;
    await step.do("track-apply", () => updateSpec(e, run.video_id, (s) => { s.tracked = { key: trackKey(spec), track: measured }; }));
  }
}

/** A video's reference sheets as stored files: the characters' and each place's (by placeKey). */
type Sheets = { character?: string; places: Record<string, string>; scenes: Record<string, string> };
/**
 * A picture, paid once; one the model refused (its filter is sometimes wrong) is drawn once more with the fallback
 * model, and a second refusal is thrown.
 */
async function drawPicture(e: Env, step: WorkflowStep, run: RunInfo, name: string, m: PendingMedia, phase: Phase, references?: () => Promise<Reference[]>) {
  return generateMedia(e, step, run, name, m, phase, undefined, references).catch((error) => {
    if ((error as Error)?.message !== "GENERATION_REJECTED") throw error;
    console.warn("Picture refused, drawing it with the fallback model", { runId: run.id, name });
    return generateMedia(e, step, run, `${name}-again`, m, phase, undefined, references, true);
  });
}
/**
 * How long a HeyGen Video clip is asked for: the time its scene is on screen (on the voice's clock, transitions
 * included), in whole seconds, from 5 (HeyGen's shortest) up to the length chosen for it (5 or 10, what its credits
 * paid for). HeyGen bills by the second, so a 6-second scene is no longer paid as a 10-second clip. Without the
 * voice's timing (or a scene of its own on screen) it is the chosen length. A film's cutaway (MiniMax H3 Max, billed
 * by the second too) is asked for the same way, from `least` 2 seconds.
 */
async function clipLength(e: Env, run: RunInfo, m: PendingMedia, least: number = CLIP_SECONDS): Promise<number> {
  const chosen = m.seconds === 10 ? 10 : CLIP_SECONDS;
  const n = m.path[0] === "scenes" ? Number(m.path[1]) : NaN;
  if (!Number.isInteger(n)) return chosen;
  try {
    const spec = await loadSpec(e, run.video_id);
    if (isHighlight(spec)) return chosen;
    const seconds = sceneOnScreen(spec, await narrationContext(e, run.user_id, spec), n);
    return seconds == null ? chosen : Math.min(chosen, Math.max(least, Math.ceil(seconds - 0.01)));
  } catch {
    return chosen;
  }
}
/** HeyGen's answers that mean it didn't make the clip: failed it (twice), refused it, the key or its credits, too busy, too slow. */
const KLING_INSTEAD = ["GENERATION_FAILED", "GENERATION_REJECTED", "GENERATION_UNAVAILABLE", "GENERATION_BUSY", "GENERATION_TIMEOUT"];
/** A scene's clip model: the one an administrator chose for it (when they may), else everyone's (FAL_CLIP_MODEL). */
async function sceneClipModel(e: Env, run: RunInfo, m: PendingMedia) {
  return clipModelFor(e, m.clipModel ? await ownerIsAdmin(e, run.user_id) : false, m.clipModel);
}
/**
 * A clip, paid once. A HeyGen Video clip (from the scene's picture) HeyGen failed to make is asked for once more as a
 * new job, after HeyGen's copy of the failed one is deleted (not when HeyGen is busy: it may still be making the first
 * job, which a new one would bill again). When HeyGen can't make it after all (failed twice, refused it, the key or its
 * credits, busy, too slow), it is made with Kling instead, for the same credits, so the video is still made; HeyGen's
 * copies are deleted, and the clip is marked (meta.fallback) for the operator summary. Kling's own failure is thrown.
 * `model` is the scene's, settled once by makeVideo.
 */
async function makeClip(e: Env, step: WorkflowStep, run: RunInfo, name: string, m: PendingMedia, phase: Phase, model: ClipModel, from?: () => Promise<string>) {
  if (model !== "heygen-video-1" || !from) return generateMedia(e, step, run, name, m, phase, from);
  try {
    try {
      return await generateMedia(e, step, run, name, m, phase, from);
    } catch (error) {
      if ((error as Error)?.message !== "GENERATION_FAILED") throw error;
      const job = await step.do(`${name}-failed`, async () => heygenJob((await readState(e, run.id)).tickets?.[name]));
      if (!job) throw error;
      console.warn("HeyGen clip failed, asking for it again", { runId: run.id, name, code: "GENERATION_FAILED" });
      await step.do(`${name}-forget-failed`, safe, () => forgetHeyGenVideo(e, job));
      return await generateMedia(e, step, run, `${name}-again`, m, phase, from);
    }
  } catch (error) {
    const code = (error as Error)?.message;
    // Only when HeyGen didn't make the clip. Anything else (a request whose answer was lost, a made clip HeyGen can't
    // hand over for now, our own storage or database) ends the run: a Kling clip would be paid for on top.
    if (!KLING_INSTEAD.includes(code)) throw error;
    console.warn("HeyGen clip not made, making it with Kling", { runId: run.id, name, code });
    await step.do(`${name}-forget-heygen`, safe, async () => {
      const tickets = (await readState(e, run.id)).tickets || {};
      for (const job of [heygenJob(tickets[name]), heygenJob(tickets[`${name}-again`])]) if (job) await forgetHeyGenVideo(e, job);
    });
    return generateMedia(e, step, run, `${name}-kling`, m, phase, from, undefined, false, "kling");
  }
}
/**
 * The video's reference sheets (shared/formats.ts pictureSheets), each made once and kept with the video (its
 * picture's meta.sheet): a sheet made for an earlier version is used again while its prompt is the same. An episode
 * of a series takes its main character's sheet from the series (server/characters.ts). None when
 * FAL_REFERENCE_MODEL is "off"; a sheet refused twice is left out (its scenes are drawn without it).
 */
async function makeSheets(e: Env, step: WorkflowStep, run: RunInfo, spec: StorySpec, phase: Phase): Promise<Sheets> {
  const out: Sheets = { places: {}, scenes: {} };
  if (!referenceModel(e)) return out;
  for (const [n, sheet] of pictureSheets(spec).entries()) {
    const key = await step.do(`sheet-${n}`, safe, async () => {
      const known = await e.DB.prepare(
        "SELECT object_key FROM media_assets WHERE video_id=? AND user_id=? AND kind='ai_image' AND status='ready' AND json_extract(meta,'$.sheet')=? ORDER BY created_at DESC LIMIT 1",
      ).bind(run.video_id, run.user_id, sheet.key).first<{ object_key: string }>();
      if (known) return known.object_key;
      // An episode's main character is drawn from its series' sheet, the same drawing for every episode.
      return sheet.kind === "character" ? seriesCharacter(e, run.video_id, run.user_id, sheet.key) : null;
    }) ?? await (async () => {
      const m: PendingMedia = { kind: "image", prompt: sheet.prompt, path: [], key: "", sheet: sheet.key };
      // A film's master shot of a place is drawn from the sheets made before it: the characters' and the place's.
      const from = sheet.kind === "scene" ? () => referencePictures(e, run, out, sheet.place) : undefined;
      const assetId = await drawPicture(e, step, run, `sheet-${n}-draw`, m, phase, from).catch((error) => {
        if ((error as Error)?.message !== "GENERATION_REJECTED") throw error;
        return null;
      });
      // The first episode to draw its series' character: the sheet is kept for the episodes after it.
      if (assetId && sheet.kind === "character") await step.do(`sheet-${n}-series`, safe, () => keepSeriesCharacter(e, run.video_id, run.user_id, sheet.key, assetId));
      return assetId && step.do(`sheet-${n}-file`, async () =>
        (await e.DB.prepare("SELECT object_key FROM media_assets WHERE id=?").bind(assetId).first<{ object_key: string }>())?.object_key ?? null);
    })();
    if (!key) continue;
    if (sheet.kind === "character") out.character = key;
    else if (sheet.kind === "scene" && sheet.place) out.scenes[sheet.place] = key;
    else if (sheet.place) out.places[sheet.place] = key;
  }
  return out;
}
/**
 * The reference sheets a scene's picture is drawn from: the characters' and, when several scenes are set in its
 * place, the place's (in a film: the master shot of the place); never another scene's picture, so no framing or
 * mistake is carried from scene to scene.
 */
async function referencePictures(e: Env, run: RunInfo, sheets: Sheets, place = ""): Promise<Reference[]> {
  const refs: Reference[] = [];
  if (sheets.character) refs.push({ url: await inputUrl(e, run.id, sheets.character), role: "character" });
  // A film's shot is drawn from the master shot of its place (the room with its people in it), which stands in for
  // the empty place: every cut of a scene then shows the same room and the same people.
  const master = sheets.scenes[placeKey(place)], here = sheets.places[placeKey(place)];
  if (place.trim() && master) refs.push({ url: await inputUrl(e, run.id, master), role: "scene" });
  else if (place.trim() && here) refs.push({ url: await inputUrl(e, run.id, here), role: "place" });
  return refs;
}

/**
 * The owner's photos a video's pictures are drawn with, as capability links in the owner's order. They are the
 * owner's own uploads, checked when the video was saved (server/videos.ts).
 */
async function photoReferences(e: Env, run: RunInfo, ids: string[], role: Reference["role"]): Promise<Reference[]> {
  if (!ids.length) return [];
  const rows = (await e.DB.prepare(`SELECT id,object_key FROM media_assets WHERE user_id=? AND status='ready' AND mime LIKE 'image/%' AND id IN (${ids.map(() => "?").join(",")})`)
    .bind(run.user_id, ...ids).all<{ id: string; object_key: string }>()).results;
  const keys = new Map(rows.map((r) => [r.id, r.object_key]));
  // A photo deleted since: the video can't show what it showed without it.
  if (ids.some((id) => !keys.has(id))) throw new Error("MEDIA_INPUT");
  const refs: Reference[] = [];
  for (const id of ids) refs.push({ url: await inputUrl(e, run.id, keys.get(id)!), role });
  return refs;
}
/** The photos of an ad's product (shared/ad.ts): what its pictures are drawn from and its shots filmed with. */
const productPhotos = (e: Env, run: RunInfo, spec: StorySpec) => photoReferences(e, run, spec.product?.assets ?? [], "product");
/** The photos of the people a video is for (shared/people.ts): its pictures show them. */
const peoplePhotos = (e: Env, run: RunInfo, spec: StorySpec) => photoReferences(e, run, spec.people?.assets ?? [], "person");
/**
 * An ad's one shot: the model it is filmed with, and how long it is asked for: as long as the voice recorded for it
 * (shared/ad.ts oneShotSeconds), else the `estimate` made from its script.
 */
async function oneShotPlan(e: Env, run: RunInfo, estimate: number): Promise<{ seconds: number; model: AdModel }> {
  const spec = await loadSpec(e, run.video_id);
  const model = (isHighlight(spec) ? undefined : spec.product?.model) ?? "seedance";
  if (isHighlight(spec)) return { seconds: estimate, model };
  try {
    const voice = await narrationContext(e, run.user_id, spec);
    return { seconds: voice.duration > 0 ? oneShotSeconds(voice.duration, model) : estimate, model };
  } catch {
    return { seconds: estimate, model };
  }
}
/** What the ad's product is called, for the video model (empty when the owner gave no name). */
async function productName(e: Env, run: RunInfo) {
  const spec = await loadSpec(e, run.video_id);
  return isHighlight(spec) ? "" : spec.product?.name ?? "";
}
/** Whether the run's owner is an administrator, who may choose a scene's clip model (FAL_CLIP_MODEL_ADMIN). */
async function ownerIsAdmin(e: Env, userId: string) {
  const user = await e.DB.prepare("SELECT * FROM users WHERE id=?").bind(userId).first<DbUser>();
  return !!user && isAdmin(e, user);
}

/**
 * The stretch of the voice a talking scene's lips move to, as a file of its own, and its capability link: the scene's
 * time on the voice's clock (from where its segment starts in the render, so the clip and the recording stay in
 * step), cut from the recording and followed by silence up to the shortest sound the lip-sync model takes. Kept with
 * the video as a voice file; the render does not use it, so it goes with the files the video no longer needs.
 */
async function lineAudio(e: Env, run: RunInfo, m: PendingMedia) {
  const spec = await loadSpec(e, run.video_id);
  const n = Number(m.path[1]);
  if (isHighlight(spec) || !Number.isInteger(n)) throw new Error("GENERATION_FAILED");
  const narration = await narrationContext(e, run.user_id, spec);
  const timing = storyTiming(spec.scenes, narration.words, Math.min(180, narration.duration), narration.cuts);
  const part = storySegments(timing, spec.scenes.map((s) => s.transition)).find((p) => p.scene === n);
  const recording = part && narration.key ? await e.MEDIA.get(narration.key) : null;
  if (!part || !recording) throw new Error("GENERATION_FAILED");
  const file = new Uint8Array(await recording.arrayBuffer()), header = new DataView(file.buffer, file.byteOffset, 44);
  // The AI voice's own recording: a plain WAV, 16-bit (server/providers/elevenlabs.ts wav).
  const rate = header.getUint32(24, true), frame = header.getUint16(32, true);
  if (file.length < 44 || header.getUint16(34, true) !== 16 || !rate || !frame) throw new Error("GENERATION_FAILED");
  const at = (seconds: number) => 44 + Math.min(Math.floor((file.length - 44) / frame), Math.max(0, Math.round(seconds * rate))) * frame;
  const line = file.subarray(at(part.from / FPS), at((part.from + part.frames) / FPS));
  const pcm = new Uint8Array(Math.max(line.length, Math.ceil(LIP_SYNC_MIN_SECONDS * rate) * frame));
  pcm.set(line);
  const assetId = uid(), key = mediaKey(run.user_id, assetId, "wav"), audio = wav(pcm, rate);
  await e.MEDIA.put(key, audio, { httpMetadata: { contentType: "audio/wav" } });
  await recordFile(e, key, e.DB.prepare(
    "INSERT INTO media_assets(id,user_id,video_id,kind,name,object_key,mime,bytes,duration,status,meta,created_at,updated_at) VALUES (?,?,?,'voice',?,?,'audio/wav',?,?,'ready','{\"ai\":true,\"line\":true}',?,?)",
  ).bind(assetId, run.user_id, run.video_id, `Line of scene ${n + 1}`, key, audio.length, pcm.length / frame / rate, now(), now()));
  return inputUrl(e, run.id, key);
}

/** The voices a film's shots are said in: each speaker's, and the video's own for a line nobody of the cast says. */
const pendingVoices = (spec: StorySpec) => (spec.narration.kind === "voice" ? [...new Set(spec.scenes.map((s) => s.voiceId || (spec.narration as { voiceId: string }).voiceId))] : []);
const SAMPLE = "SELECT object_key FROM media_assets WHERE video_id=? AND user_id=? AND kind='voice' AND status='ready' AND json_extract(meta,'$.sample')=? ORDER BY created_at DESC LIMIT 1";
/**
 * A short recording of a voice, for the shots of a film said in it (shared/drama.ts): the AI voice reading a few of
 * the episode's own lines (so it is in the episode's language), between the two and fifteen seconds the video model
 * takes as a reference. Made once per video and voice and kept with the video as a voice file (meta.sample), so a
 * shot made again later sounds like the others.
 */
async function voiceSample(e: Env, run: RunInfo, spec: StorySpec, voiceId: string) {
  const known = await e.DB.prepare(SAMPLE).bind(run.video_id, run.user_id, voiceId).first<{ object_key: string }>();
  if (known) return known.object_key;
  await e.DB.prepare("UPDATE runs SET phase='voice',updated_at=? WHERE id=?").bind(now(), run.id).run();
  const narrator = spec.narration.kind === "voice" ? spec.narration.voiceId : voiceId;
  const spoken = await speak(e, voiceId, voiceSampleText(spec.scenes, voiceId, narrator), spec.language || "en", "original", undefined, run.user_id);
  // The AI voice's own recording: 24 kHz, 16-bit mono (server/providers/elevenlabs.ts), cut or followed by silence to fit.
  const rate = 24000, frame = 2, recorded = spoken.audio.subarray(44);
  const pcm = new Uint8Array(Math.min(Math.floor(VOICE_SAMPLE_SECONDS.max * rate) * frame, Math.max(Math.ceil(VOICE_SAMPLE_SECONDS.min * rate) * frame, recorded.length)));
  pcm.set(recorded.subarray(0, pcm.length));
  const assetId = uid(), key = mediaKey(run.user_id, assetId, "wav"), audio = wav(pcm, rate);
  await e.MEDIA.put(key, audio, { httpMetadata: { contentType: "audio/wav" } });
  await recordFile(e, key, e.DB.prepare(
    "INSERT INTO media_assets(id,user_id,video_id,kind,name,object_key,mime,bytes,duration,status,meta,created_at,updated_at) VALUES (?,?,?,'voice','Voice sample',?,'audio/wav',?,?,'ready',?,?,?)",
  ).bind(assetId, run.user_id, run.video_id, key, audio.length, pcm.length / frame / rate, JSON.stringify({ ai: true, sample: voiceId }), now(), now()));
  return key;
}
/** The capability link of the video's sample of a voice (made before its shots). */
async function voiceSampleUrl(e: Env, run: RunInfo, voiceId: string) {
  const sample = await e.DB.prepare(SAMPLE).bind(run.video_id, run.user_id, voiceId).first<{ object_key: string }>();
  if (!sample) throw new Error("VOICE_FAILED");
  return inputUrl(e, run.id, sample.object_key);
}

/**
 * The capability link of the cast's reference sheet for a film's shot that shows one of the cast (its picture names
 * someone who speaks in the film); none for a shot of a thing or an empty place, or when the video has no sheet. The
 * sheet is the video's own, or its series' (server/characters.ts), as its pictures were drawn from.
 */
async function castSheetUrl(e: Env, run: RunInfo, m: PendingMedia) {
  const spec = await loadSpec(e, run.video_id);
  const scene = isHighlight(spec) ? undefined : spec.scenes[Number(m.path[1])];
  if (isHighlight(spec) || !scene || !referenceModel(e)) return undefined;
  const cast = new Set(spec.scenes.flatMap((s) => (s.speaker?.trim() ? [s.speaker.trim().toLowerCase()] : [])));
  if (![...cast].some((name) => scene.description.toLowerCase().includes(name))) return undefined;
  const sheet = pictureSheets(spec).find((s) => s.kind === "character");
  if (!sheet) return undefined;
  const known = await e.DB.prepare(
    "SELECT object_key FROM media_assets WHERE video_id=? AND user_id=? AND kind='ai_image' AND status='ready' AND json_extract(meta,'$.sheet')=? ORDER BY created_at DESC LIMIT 1",
  ).bind(run.video_id, run.user_id, sheet.key).first<{ object_key: string }>();
  const key = known?.object_key ?? await seriesCharacter(e, run.video_id, run.user_id, sheet.key);
  return key ? inputUrl(e, run.id, key) : undefined;
}

type Take = { key: string; trim: number; seconds: number; words: CaptionWord[] };
/** Listening to a short clip: a minute is plenty, and it is asked once (each call is billed). */
const listen = { retries: { limit: 0, delay: "1 second" as const }, timeout: "3 minutes" as const };
/**
 * A film's shot, paid once, and its take (shared/drama.ts): the clip is listened to (ElevenLabs Scribe) for where its
 * line starts and ends and when each word is said. A clip in which the line was not heard (the model said something
 * else, or nothing) is made once more, at no charge to the owner, and the better of the two is kept; a clip nobody
 * could listen to is kept whole, its words spread over it.
 */
async function makeTake(e: Env, step: WorkflowStep, run: RunInfo, name: string, m: PendingMedia, phase: Phase): Promise<{ assetId: string; take: Take }> {
  const from = () => sourcePicture(e, run, m);
  const first = await generateMedia(e, step, run, name, m, phase, from);
  const heard = await step.do(`${name}-heard`, listen, () => hearTake(e, run, m, first));
  if (heard.score < 0 || heard.score >= TAKE_HEARD) return { assetId: first, take: heard.take };
  console.warn("Line not heard in a shot, making it again", { runId: run.id, name, heard: Math.round(heard.score * 100) });
  // The first take stands when the second can't be made (refused, failed): the episode is still made.
  const second = await generateMedia(e, step, run, `${name}-again`, m, phase, from).catch((error) => {
    console.warn("Second take not made", { runId: run.id, name, code: error instanceof Error && /^[A-Z_]{3,40}$/.test(error.message) ? error.message : "INTERNAL" });
    return null;
  });
  if (!second) return { assetId: first, take: heard.take };
  const again = await step.do(`${name}-again-heard`, listen, () => hearTake(e, run, m, second));
  return again.score >= heard.score ? { assetId: second, take: again.take } : { assetId: first, take: heard.take };
}
/** What is heard in a shot's clip, as its take; `score` is the share of the line heard (-1: it could not be listened to). */
async function hearTake(e: Env, run: RunInfo, m: PendingMedia, assetId: string): Promise<{ score: number; take: Take }> {
  const spec = await loadSpec(e, run.video_id);
  const scene = isHighlight(spec) ? undefined : spec.scenes[Number(m.path[1])];
  const a = await e.DB.prepare("SELECT object_key,duration FROM media_assets WHERE id=? AND user_id=? AND status='ready'").bind(assetId, run.user_id).first<{ object_key: string; duration: number }>();
  if (isHighlight(spec) || !scene || !a || spec.narration.kind !== "voice") throw new Error("GENERATION_FAILED");
  let said: CaptionWord[] | null = null;
  try {
    const file = await e.MEDIA.get(a.object_key);
    if (file) said = (await transcribe(e, { body: file.body, size: file.size, type: "video/mp4", name: "shot.mp4" }, a.duration)).words;
  } catch (error) {
    console.warn("Shot not listened to", { runId: run.id, code: error instanceof Error && /^[A-Z_]{3,40}$/.test(error.message) ? error.message : "INTERNAL" });
  }
  const { score, ...take } = takeOf(scene.text, said ?? [], a.duration > 0.5 ? a.duration : m.acted?.seconds ?? 5);
  return { score: said ? score : -1, take: { key: takeKey(scene, spec.narration.voiceId), ...take } };
}

/** The capability link of the picture a clip is made from: the asset in field `from` of the same scene. */
async function sourcePicture(e: Env, run: RunInfo, m: PendingMedia) {
  const row = await e.DB.prepare("SELECT spec FROM videos WHERE id=?").bind(run.video_id).first<{ spec: string }>();
  let target = json<any>(row?.spec, null);
  for (const part of m.path) target = target?.[part];
  const id = target?.[m.from!];
  const a = typeof id === "string" && await e.DB.prepare("SELECT object_key FROM media_assets WHERE id=? AND user_id=? AND status='ready'").bind(id, run.user_id).first<{ object_key: string }>();
  if (!a) throw new Error("GENERATION_FAILED");
  return inputUrl(e, run.id, a.object_key);
}

/**
 * The AI voice, paid once, timed by the words as written. Timings that are missing, or that do not match the script
 * word for word, are asked of forced alignment (rech-bg's fallback); its failure never costs the paid voice: the render
 * then spreads the scenes over it without subtitles.
 */
async function makeNarration(e: Env, step: WorkflowStep, run: RunInfo, spec: StorySpec, phase: Phase) {
  if (spec.narration.kind !== "voice") return;
  // The voice is asked for the script with each scene's tone as an audio tag; its timings skip the tags, so its words
  // are counted, and aligned if need be, against the plain script.
  const voiceId = spec.narration.voiceId, script = storyScript(spec.scenes), voiced = voicedScript(spec.scenes);
  const voice = await step.do("narration", once, async () => {
    const s = await readState(e, run.id);
    if (s.assets?.voice && s.tickets?.words) return { assetId: s.assets.voice, seconds: Number(s.tickets.voiceSeconds) || 0, words: s.tickets.words as any[] };
    if (s.claims?.voice) throw new Error("VOICE_FAILED");
    await patchState(e, run.id, (s) => { (s.claims ||= {}).voice = true; });
    await phase("voice");
    // A drama's dialogue: each stretch in its speaker's voice, joined into one recording; else the one voice says it all.
    const turns = voiceRuns(voiceId, spec.scenes);
    const result = turns.length > 1
      ? await speakDialogue(e, turns.map((t) => ({ voiceId: t.voiceId, text: voicedScript(spec.scenes.slice(t.from, t.to)) })), spec.language || "en", run.user_id)
      : await speak(e, turns[0]?.voiceId ?? voiceId, voiced, spec.language || "en", "original", undefined, run.user_id);
    const assetId = uid(), key = mediaKey(run.user_id, assetId, "wav");
    await e.MEDIA.put(key, result.audio, { httpMetadata: { contentType: "audio/wav" } });
    await recordFile(e, key, e.DB.prepare(
      "INSERT INTO media_assets(id,user_id,video_id,kind,name,object_key,mime,bytes,duration,status,meta,created_at,updated_at) VALUES (?,?,?,'voice','Voiceover',?,'audio/wav',?,?,'ready','{\"ai\":true}',?,?)",
    ).bind(assetId, run.user_id, run.video_id, key, result.audio.length, result.seconds, now(), now()));
    await patchState(e, run.id, (s) => { (s.assets ||= {}).voice = assetId; (s.tickets ||= {}).words = result.words; s.tickets.voiceSeconds = result.seconds; });
    return { assetId, seconds: result.seconds, words: result.words };
  });
  const words = await step.do("narration-timing", { retries: { limit: 0, delay: "1 second" }, timeout: "3 minutes" }, async () => {
    if (voice.words.length === textWords(script).length) return voice.words;
    try {
      const key = (await e.DB.prepare("SELECT object_key FROM media_assets WHERE id=?").bind(voice.assetId).first<{ object_key: string }>())?.object_key;
      const wav = key && await e.MEDIA.get(key);
      if (!wav) return voice.words;
      return await forcedAlignment(e, new Blob([await wav.arrayBuffer()], { type: "audio/wav" }), script, voice.seconds);
    } catch (error) {
      console.warn("Narration timing unavailable", { runId: run.id, code: error instanceof Error && /^[A-Z_]{3,40}$/.test(error.message) ? error.message : "INTERNAL" });
      return voice.words;
    }
  });
  await step.do("narration-apply", () => updateSpec(e, run.video_id, (s) => {
    s.generated = { key: narrationKey(narrationVoice(voiceId, spec.scenes), voiced), voiceAssetId: voice.assetId, words };
  }));
}

/** Every file the render reads, resolved to its R2 key and length (owner's files, library items, the voice). */
async function resolveContext(e: Env, run: RunInfo, spec: Spec): Promise<PlanContext> {
  const media: Record<string, Media> = {};
  const assets = referencedAssets(spec);
  // A clip's video brings the words said in its moment (captions and cuts) — only those: a long video's whole
  // transcript would not fit in a step's result.
  const moment = isHighlight(spec) ? spec.source : null;
  if (assets.length)
    for (const a of (await e.DB.prepare(`SELECT id,object_key,mime,duration,width,height,kind,meta FROM media_assets WHERE user_id=? AND status='ready' AND id IN (${assets.map(() => "?").join(",")})`)
      .bind(run.user_id, ...assets).all<any>()).results)
      media[a.id] = {
        // A demo's recording is kept as a clip of the video, but nothing in it is AI-made.
        key: a.object_key, kind: a.mime.split("/")[0], duration: a.duration, width: a.width, height: a.height, ai: ["ai_image", "ai_clip"].includes(a.kind) && !json<any>(a.meta, {}).demo,
        ...(moment && moment.assetId === a.id && { words: storedTranscript(a.meta, Math.max(0, moment.start - 2), moment.end + 2)?.words || [] }),
      };
  const items = referencedLibrary(spec);
  if (items.length)
    for (const l of (await e.DB.prepare(`SELECT id,object_key,mime,duration,ai FROM library_items WHERE id IN (${items.map(() => "?").join(",")})`).bind(...items).all<any>()).results)
      // A library item made with AI is disclosed like the owner's AI pictures.
      media[l.id] = { key: l.object_key, kind: l.mime.split("/")[0], duration: l.duration, ai: !!l.ai };
  for (const id of [...assets, ...items]) if (!media[id]) throw new Error("MEDIA_INPUT");
  // Free-trial videos carry a small mark with the product's name.
  return { media, narration: isHighlight(spec) ? undefined : await narrationContext(e, run.user_id, spec), watermark: run.payload.watermark ? PRODUCT.name : "" };
}

/** Submits the render (to a free container), waits for it and returns its final status. */
async function renderJob(e: Env, step: WorkflowStep, run: RunInfo, part: Plan["compose"], phase: Phase): Promise<RenderStatus> {
  // The step keeps only the job's id and its links: the plan itself (with the whole subtitle script, over a megabyte
  // for a long video or a busy caption style) is more than a step may return (1 MiB), and is the same on every replay.
  const links = await step.do("compose-payload", async () => {
    const urls: string[] = [];
    for (const key of part.keys) urls.push(await inputUrl(e, run.id, key));
    return { id: (await readState(e, run.id)).jobs!.compose, urls };
  });
  const { keys: _keys, ...rest } = part;
  const payload = { ...rest, ...links } as unknown as RenderPayload;
  // Up to ~40 minutes: renders take a minute or two, plus waiting for a free container.
  for (let i = 0; i < 240; i++) {
    const status = await step.do(`compose-render-${i}`, { retries: { limit: 2, delay: "10 seconds" }, timeout: "2 minutes" }, async (): Promise<RenderStatus> => {
      await phase("rendering");
      const s = await readState(e, run.id);
      let slot = s.slots?.compose ?? null;
      if (slot === null || !(s.claims?.["compose-accepted"])) {
        slot = await submitRender(e, payload, slot, (n) => patchState(e, run.id, (st) => { (st.slots ||= {}).compose = n; }).then(() => undefined));
        if (slot === null) return { status: "running" };
        await patchState(e, run.id, (st) => { (st.claims ||= {})["compose-accepted"] = true; });
      }
      return renderStatus(e, slot, payload.id);
    });
    if (status.status === "completed") {
      // A renderer from before sound effects (its image not rolled out yet) finishes without them: never a video that
      // quietly lacks them; the run fails and is refunded, to be made again once the renderer is updated.
      const sounds = part.sounds?.length ?? 0;
      if (sounds && status.sounds !== sounds) {
        console.error("Renderer outdated", { runId: run.id, sounds, mixed: status.sounds ?? null });
        throw new Error("RENDERER_OUTDATED");
      }
      return status;
    }
    if (status.status === "failed") {
      const code = typeof status.error === "string" && /^MEDIA_[A-Z_]+$/.test(status.error) ? status.error : "MEDIA_PROCESSING_FAILED";
      // What FFmpeg said: Workers Logs tell one failure from another (the person reads the code's message).
      console.error("Render failed", { runId: run.id, code, detail: typeof status.detail === "string" ? status.detail.slice(0, 240) : null });
      throw new Error(code);
    }
    await step.sleep(`compose-wait-${i}`, "8 seconds");
  }
  throw new Error("MEDIA_TIMEOUT");
}

/** Waits for a renderer job (on a free container) and returns its final status and the slot that holds it. */
async function rendererJob(e: Env, step: WorkflowStep, name: string, payload: RenderPayload, rounds: number, wait: "4 seconds" | "8 seconds" | "15 seconds") {
  let slot: number | null = null, result: RenderStatus | null = null;
  for (let i = 0; i < rounds && !result; i++) {
    const r = await step.do(`${name}-${i}`, { retries: { limit: 2, delay: "10 seconds" }, timeout: "2 minutes" }, async () => {
      if (slot === null) {
        const accepted = await submitRender(e, payload, null, async () => {});
        if (accepted === null) return { slot: null, status: { status: "running" } as RenderStatus };
        return { slot: accepted, status: await renderStatus(e, accepted, payload.id) };
      }
      return { slot, status: await renderStatus(e, slot, payload.id) };
    });
    slot = r.slot;
    if (r.status.status === "completed") result = r.status;
    else if (r.status.status === "failed") throw new Error(r.status.error || "MEDIA_FORMAT");
    else await step.sleep(`${name}-wait-${i}`, wait);
  }
  if (!result || slot === null) throw new Error("MEDIA_TIMEOUT");
  return { slot, result };
}

/**
 * Checks an uploaded video or track with the renderer (length, picture size, sound) before it can be used, then
 * looks for speech in it. A ready file with speech pending ("Find speech") only has its speech looked for.
 */
async function inspectUpload(e: Env, step: WorkflowStep, assetId: string) {
  const asset = await step.do("load", async () => e.DB.prepare("SELECT id,user_id,kind,mime,meta,status,duration FROM media_assets WHERE id=? AND status IN ('checking','ready')").bind(assetId).first<any>());
  if (!asset) return;
  if (asset.status === "ready") return findSpeech(e, step, asset.id);
  const meta = json<any>(asset.meta, {});
  // Videos as long as the plan allowed when they were uploaded (long videos on paid plans), tracks up to 10 minutes.
  const longest = asset.mime.startsWith("video/") && Number(meta.maxSeconds) > SPEECH_MAX_SECONDS ? Math.min(Number(meta.maxSeconds), LONG_VIDEO_SECONDS) : SPEECH_MAX_SECONDS;
  const payload: RenderPayload = { id: asset.id, operation: "inspect", url: `${siteUrl(e)}/api/upload-inputs/${asset.id}?token=${meta.token}`, maxSeconds: longest };
  let speech = false;
  try {
    const { slot, result } = await rendererJob(e, step, "inspect", payload, 90, "4 seconds");
    if (!result.meta) throw new Error("MEDIA_TIMEOUT");
    const m = result.meta, expected = asset.mime.split("/")[0];
    if (m.kind !== expected) throw new Error("MEDIA_FORMAT");
    speech = await step.do("ready", async () => {
      // Files that may hold speech are transcribed next, for free while the day's allowance lasts (Scribe reads them
      // with a new capability token).
      const checked = { hasAudio: m.hasAudio };
      const listen = mayHaveSpeech({ ...asset, duration: result.duration || 0 }, m.hasAudio) ? await claimSpeech(e, asset.user_id, checked, result.duration || 0) : null;
      await e.DB.prepare("UPDATE media_assets SET status='ready',duration=?,width=?,height=?,meta=?,updated_at=? WHERE id=? AND status='checking'")
        .bind(result.duration || 0, m.width || 0, m.height || 0, JSON.stringify(listen || checked), now(), asset.id).run();
      await releaseRender(e, slot, asset.id);
      return !!listen;
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    await step.do("failed", () => failAsset(e, asset.id, ({
      MEDIA_TOO_LARGE: "This video is too large (over 4096 pixels or 9 megapixels per frame).",
      MEDIA_TOO_LONG: longest > SPEECH_MAX_SECONDS ? `Videos can be up to ${Math.round(longest / 3600)} hours long.` : asset.mime.startsWith("video/") ? "Videos can be up to 10 minutes long on the free trial; paid plans take videos up to 2 hours." : "Tracks can be up to 10 minutes long.",
      MEDIA_FORMAT: "This file can't be read. Use MP4, MOV or WebM videos and MP3, WAV, M4A or OGG tracks.",
      MEDIA_TIMEOUT: "Checking this file took too long. Try uploading it again.",
    } as Record<string, string>)[code] || "This file couldn't be checked. Try uploading it again."));
  }
  if (speech) await findSpeech(e, step, asset.id);
}

/** Downloading an imported video: one more try after a minute (a dropped connection), 40 minutes each at most. */
const importOnce = { retries: { limit: 1, delay: "1 minute" as const }, timeout: "45 minutes" as const };
/**
 * A video imported from a link (server/imports.ts): downloaded into storage, then checked and transcribed like an
 * upload. A failed download fails the file with the reason; nothing is charged.
 */
async function importVideo(e: Env, step: WorkflowStep, assetId: string) {
  try {
    if (!(await step.do("import", importOnce, () => downloadImport(e, assetId)))) return;
  } catch (error) {
    console.warn("Import failed", { assetId, code: error instanceof Error && /^[A-Z_]{3,40}$/.test(error.message) ? error.message : error instanceof Error ? error.name : "INTERNAL" });
    await step.do("import-failed", () => failAsset(e, assetId, importFailure(error)));
    return;
  }
  await inspectUpload(e, step, assetId);
}

/** Changes a file's meta (read fresh, so other changes are kept). */
async function patchMeta(e: Env, assetId: string, change: (meta: any) => void) {
  const row = await e.DB.prepare("SELECT meta FROM media_assets WHERE id=?").bind(assetId).first<{ meta: string }>();
  if (!row) return;
  const meta = json<any>(row.meta, {});
  change(meta);
  await e.DB.prepare("UPDATE media_assets SET meta=?,updated_at=? WHERE id=?").bind(JSON.stringify(meta), now(), assetId).run();
}
/** Calls to Scribe: once (each is billed), and long enough for two hours of sound. */
const scribeOnce = { retries: { limit: 0, delay: "1 second" as const }, timeout: "50 minutes" as const };
/**
 * Transcribes a ready file whose speech is pending: it is uploaded to ElevenLabs Scribe from storage. A free
 * transcription that fails leaves the file usable, without subtitles ("failed"; it can be tried again); a paid one
 * (`paid`: a run of kind "speech") also fails its run, which refunds the credits. A free one then finds the moments
 * asked for meanwhile (a paid run does that after it completes).
 */
async function findSpeech(e: Env, step: WorkflowStep, assetId: string, paid = false) {
  const job = await step.do("speech-start", async () => {
    const a = await e.DB.prepare("SELECT meta,status,duration FROM media_assets WHERE id=?").bind(assetId).first<any>();
    const meta = json<any>(a?.meta, {});
    if (a?.status !== "ready" || meta.speech?.status !== "pending" || !meta.listen) return null;
    return { duration: Number(a.duration) || 0, claim: uid() };
  });
  if (!job) {
    if (paid) throw new Error("SPEECH_INVALID");
    return;
  }
  try {
    await step.do("speech-transcribe", scribeOnce, async () => {
      // Paid once: the claim is stored before the call, so a step that runs again after it (its answer lost) stops.
      const before = await e.DB.prepare("SELECT meta FROM media_assets WHERE id=?").bind(assetId).first<{ meta: string }>();
      if (json<any>(before?.meta, {}).speech?.claim) throw new Error("SPEECH_UNCERTAIN");
      const a = await e.DB.prepare("SELECT object_key,mime FROM media_assets WHERE id=?").bind(assetId).first<{ object_key: string; mime: string }>();
      const stored = a && await e.MEDIA.get(a.object_key);
      if (!a || !stored) throw new Error("SPEECH_INVALID");
      await patchMeta(e, assetId, (meta) => { meta.speech = { ...meta.speech, claim: job.claim }; });
      const transcript = await transcribe(e, { body: stored.body, size: stored.size, type: a.mime, name: `upload.${extOf(a.mime)}` }, job.duration);
      await patchMeta(e, assetId, (meta) => {
        const found = transcript.words.length > 0;
        meta.speech = { status: found ? "found" : "none", at: now(), ...(found && transcript.language && { language: transcript.language }) };
        if (found) meta.transcript = transcript;
        else delete meta.transcript;
        delete meta.listen;
      });
    });
  } catch (error) {
    // Never a failed upload: the file stays ready, only without subtitles. The code says why (shown to the owner).
    const code = error instanceof Error && /^[A-Z_]{3,40}$/.test(error.message) ? error.message : "INTERNAL";
    console.error("Speech not found", { assetId, code });
    await step.do("speech-failed", () => patchMeta(e, assetId, (meta) => {
      meta.speech = { status: "failed", at: now(), code };
      delete meta.listen;
    }));
    if (paid) {
      await step.do("speech-failed-moments", () => momentsAfterSpeech(e, assetId));
      throw error;
    }
  }
  if (!paid) await step.do("moments", momentsStep, () => momentsAfterSpeech(e, assetId));
}

/** Files a run's renderer and providers read: capability links, valid while the run works (and 6 hours at most). */
export const renderInputs = new Hono<{ Bindings: Env }>();
renderInputs.get("/:id/:n", async (c) => {
  const run = await c.env.DB.prepare("SELECT user_id,provider FROM runs WHERE id=? AND status='running' AND created_at>?")
    .bind(c.req.param("id"), now() - 6 * 3600).first<{ user_id: string; provider: string }>();
  const s = json<RunState>(run?.provider, {});
  const n = Number(c.req.param("n"));
  const key = Number.isInteger(n) && n >= 0 ? s.inputs?.[n] : undefined;
  if (!run || !s.token || !safeEqual(s.token, c.req.query("token") || "") || !key) throw new HTTPException(404, { message: "Not found." });
  // Only this owner's files and the shared library are ever listed.
  if (!(key.startsWith(`media/${run.user_id}/`) || key.startsWith("library/"))) throw new HTTPException(404, { message: "Not found." });
  return serveObject(c.env, key, c.req.header("Range"), "no-store");
});
