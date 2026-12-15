import { z } from "zod";

// Product demos (a test, for administrators only): a narrated screen recording of a real web app being used.
//   - The owner gives the app's address and writes the narration; every scene of it (a sentence or two) carries the
//     steps done on the page while it is said, from a small fixed list: open a page, click, type, highlight, zoom,
//     scroll, wait. Steps are data, never code.
//   - After the voice is recorded, the recorder (recorder/record.cjs, its own container: server/recorder.ts) opens the
//     address in a real browser and runs each scene's steps when its words start on the voice's clock, capturing the
//     page. The recording is exactly as long as the voice.
//   - It is saved as a file of the video and becomes its background clip (`backdrop`), like an ad filmed in one shot
//     (shared/ad.ts): the render plays it behind the voice, the subtitles and the music. Nothing else is new there.
// It is the `demo` of a video of kind "demo" (shared/templates.ts). It costs what a video of its length costs; the
// recording itself is free, also when it is made again.

/** How many steps one scene can carry (the recorder refuses more: recorder/record.cjs MAX_STEPS). */
export const DEMO_MAX_STEPS = 12;
/** The picture a demo is recorded in: the page is `width / scale` CSS pixels across (540: a phone's layout). */
export const DEMO_FRAME = { width: 1080, height: 1920, scale: 2 } as const;
/** How loud a demo's own sounds (keys, clicks, pops, the camera's whoosh) play under the voice and the music (0–1). */
export const DEMO_SOUND = 0.5;
/** How late a scene's steps may start before the recording is refused (seconds): the picture would trail the voice. */
export const DEMO_LATE_SECONDS = 2.5;

/**
 * What a step points at: the words on a button, link, field or anywhere on the page (`text`, as a person reads them),
 * or a CSS selector for what has no words.
 */
export const demoTargetSchema = z.object({ by: z.enum(["text", "css"]).default("text"), value: z.string().trim().max(200) });
export type DemoTarget = z.infer<typeof demoTargetSchema>;
export const demoStepSchema = z.discriminatedUnion("do", [
  /** Opens another page of the same site: a path ("/pricing") or a full https address on it. */
  z.object({ do: z.literal("goto"), url: z.string().trim().min(1).max(500) }),
  z.object({ do: z.literal("click"), target: demoTargetSchema }),
  /** Types into what was clicked last, or into `target` (clicked first); `enter` presses Enter after it. */
  z.object({ do: z.literal("type"), target: demoTargetSchema.optional(), text: z.string().min(1).max(300), enter: z.boolean().default(false) }),
  /** A box around a part of the page for `seconds`. */
  z.object({ do: z.literal("highlight"), target: demoTargetSchema, seconds: z.number().min(0.5).max(10).default(1.6) }),
  /** Moves the camera in on a part of the page; without a target, back out to the whole page. */
  z.object({ do: z.literal("zoom"), target: demoTargetSchema.optional(), scale: z.number().min(1.1).max(3).default(1.6) }),
  /** Scrolls a part of the page into view, or the page by `y` CSS pixels (down when positive). */
  z.object({ do: z.literal("scroll"), target: demoTargetSchema.optional(), y: z.number().int().min(-20000).max(20000).default(0) }),
  z.object({ do: z.literal("wait"), seconds: z.number().min(0.1).max(20) }),
]);
export type DemoStep = z.infer<typeof demoStepSchema>;
export type DemoStepKind = DemoStep["do"];
export const demoStepKinds = ["click", "type", "highlight", "zoom", "scroll", "goto", "wait"] as const satisfies readonly DemoStepKind[];
export const demoStepNames: Record<DemoStepKind, string> = { goto: "Open a page", click: "Click", type: "Type", highlight: "Highlight", zoom: "Zoom", scroll: "Scroll", wait: "Wait" };
/** A new step of a kind, as the editor adds it. */
export function newDemoStep(kind: DemoStepKind): DemoStep {
  const target: DemoTarget = { by: "text", value: "" };
  switch (kind) {
    case "goto": return { do: "goto", url: "" };
    case "click": return { do: "click", target };
    case "type": return { do: "type", target, text: "", enter: false };
    case "highlight": return { do: "highlight", target, seconds: 1.6 };
    case "zoom": return { do: "zoom", target, scale: 1.6 };
    case "scroll": return { do: "scroll", target, y: 0 };
    case "wait": return { do: "wait", seconds: 1 };
  }
}

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|invalid|example|onion|home\.arpa)$/;
/**
 * Why an address can't be recorded, or null: only a public https site on the default port, named by a host name
 * (never an IP address), without a password in it. The recorder checks every request again (recorder/record.cjs).
 */
export function demoUrlProblem(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return "Write the app's full address, starting with https://."; }
  if (u.protocol !== "https:") return "The address must start with https://.";
  if (u.username || u.password) return "Leave passwords out of the address.";
  if (u.port) return "The address can't name a port.";
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.startsWith("[") || LOCAL_NAMES.test(host)) return "Only a public website can be recorded, by its name.";
  return null;
}
const site = (hostname: string) => hostname.toLowerCase().replace(/^www\./, "");
/** Whether a "goto" step's page belongs to the site the demo starts on (the same host, or under it). */
export function demoPageOnSite(page: string, start: string): boolean {
  try {
    const to = new URL(page.trim(), start), from = new URL(start);
    return to.protocol === "https:" && !to.port && !to.username && (site(to.hostname) === site(from.hostname) || site(to.hostname).endsWith(`.${site(from.hostname)}`));
  } catch { return false; }
}
export const demoUrlSchema = z.string().trim().max(500).refine((u) => !demoUrlProblem(u), "Only a public https website can be recorded.");
/** A title card: a title and, under it, a line (a tagline, the site's address). */
export const demoCardSchema = z.object({ title: z.string().trim().min(1).max(100), line: z.string().trim().max(160).default("") });
export type DemoCard = z.infer<typeof demoCardSchema>;
/** The colour a card has when the site names none. */
export const DEMO_CARD_COLOR = "#101418";
/** The largest logo a card takes: it goes to the recorder with the job. */
export const DEMO_LOGO_BYTES = 1_500_000;
/**
 * A demo's title cards: `intro` lies over the recording while the first scene's words are said, `outro` while the
 * last scene's are, each on the brand's colour under its logo (one of the owner's pictures: the site's own icon,
 * found when the demo was written, or one they chose).
 */
export const demoCardsSchema = z.object({
  logo: z.uuid().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default(DEMO_CARD_COLOR),
  intro: demoCardSchema.optional(),
  outro: demoCardSchema.optional(),
});
export type DemoCards = z.infer<typeof demoCardsSchema>;
/**
 * Which of a demo's cards are shown: the intro over its first scene and the outro over its last, while a scene is
 * left between them to show the app (two scenes for one card, three for both). Their scenes do no steps.
 */
export function demoCardScenes(cards: DemoCards | undefined, scenes: number): { intro: boolean; outro: boolean } {
  const intro = !!cards?.intro && scenes >= 2;
  return { intro, outro: !!cards?.outro && scenes >= (intro ? 3 : 2) };
}
/** Whether scene `index` of `scenes` is said over a title card. */
export const demoCardOver = (cards: DemoCards | undefined, index: number, scenes: number): "intro" | "outro" | null => {
  const shown = demoCardScenes(cards, scenes);
  return shown.intro && index === 0 ? "intro" : shown.outro && index === scenes - 1 ? "outro" : null;
};
export const demoSchema = z.object({
  /** The page the recording starts on. */
  url: demoUrlSchema,
  cards: demoCardsSchema.optional(),
  /** Server-owned: what the recording kept as the video's background clip was made from (demoKey); another key records again. */
  recorded: z.string().max(60).optional(),
});
export type Demo = z.infer<typeof demoSchema>;

/**
 * About how long a step takes on screen (seconds), as the recorder does it: what the editor compares with the time
 * a scene's words take, since steps that outlast their words make the picture trail the voice.
 */
export function demoStepSeconds(s: DemoStep): number {
  switch (s.do) {
    case "goto": return 2;
    case "click": return 0.8;
    case "type": return (s.target ? 1 : 0) + Math.min(4, s.text.length * 0.065) + (s.enter ? 0.3 : 0);
    case "highlight": return 0.5;
    case "zoom": return 0.7;
    case "scroll": return 0.7;
    case "wait": return s.seconds;
  }
}
export const demoStepsSeconds = (steps: readonly DemoStep[] | undefined) => (steps ?? []).reduce((n, s) => n + demoStepSeconds(s), 0);
/** What is missing in a step, or null: the editor says so before the video is made. */
export function demoStepProblem(s: DemoStep, start: string): string | null {
  if ("target" in s && s.target && !s.target.value.trim() && s.do !== "zoom" && s.do !== "scroll" && s.do !== "type") return "Say what on the page it points at.";
  if (s.do === "type" && !s.text) return "Write what is typed.";
  if (s.do === "goto" && (!s.url.trim() || !demoPageOnSite(s.url, start))) return "Give a page of the same site: a path such as /pricing.";
  return null;
}
/** A step as the recorder gets it: a target left empty (zoom out, scroll the page, type where the cursor is) is none. */
export function demoStepPayload(s: DemoStep): DemoStep {
  if ("target" in s && s.target && !s.target.value.trim()) { const { target: _target, ...rest } = s; return rest as DemoStep; }
  return s;
}
