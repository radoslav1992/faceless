export interface Env {
  DB: D1Database;
  /** Private bucket: uploads, generated media, renders, library files. */
  MEDIA: R2Bucket;
  AI: { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };
  ASSETS: Fetcher;
  /** Video runs ({runId}), upload checks ({inspectId}), imports from links ({importId}) and series episodes ({episode}). */
  CONTENT?: Workflow<{ runId?: string; inspectId?: string; importId?: string; episode?: { seriesId: string; slot: number; first?: boolean } }>;
  PUBLISH?: Workflow<{ publicationId: string }>;
  MEDIA_RENDERER?: DurableObjectNamespace;
  /** The demo recorder's containers (server/recorder.ts); without it no product demo is recorded. */
  DEMO_RECORDER?: DurableObjectNamespace;
  /** Реч БГ only (wrangler.rechbg.jsonc): Hookstreak's database and bucket, read to copy its library (server/library-import.ts). Never written. */
  HOOKSTREAK_DB?: D1Database;
  HOOKSTREAK_MEDIA?: R2Bucket;
  EMAIL?: SendEmail;
  SITE_URL?: string;
  APP_ENV?: string;
  REGISTRATION_ENABLED?: string;
  BILLING_ENABLED?: string;
  /** Rendering and AI generation (needs the renderer container and provider keys). */
  MEDIA_ENABLED?: string;
  EMAIL_FROM?: string;
  CONTACT_EMAIL?: string;
  ADMIN_EMAILS?: string;
  COMPANY_NAME?: string;
  COMPANY_ADDRESS?: string;
  /** The company's registration number, shown with its name where the law asks for it (Реч БГ: ЕИК). */
  COMPANY_ID?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** Key of the trial identifier (HMAC of the mailbox), see billing.ts trialKey. */
  TRIAL_HASH_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** Monthly prices of the paid plans (USD), and their yearly prices. */
  STRIPE_PRICE_STARTER?: string;
  STRIPE_PRICE_DAILY?: string;
  STRIPE_PRICE_DOUBLE?: string;
  STRIPE_PRICE_STUDIO?: string;
  STRIPE_PRICE_STARTER_YEARLY?: string;
  STRIPE_PRICE_DAILY_YEARLY?: string;
  STRIPE_PRICE_DOUBLE_YEARLY?: string;
  STRIPE_PRICE_STUDIO_YEARLY?: string;
  /** "true": Stripe Checkout calculates tax (needs Stripe Tax set up). */
  STRIPE_AUTOMATIC_TAX?: string;
  /** The assistant's model (server/agent.ts; default Claude Sonnet 5.5) and how hard it thinks: low (default), medium or high. */
  AGENT_MODEL?: string;
  AGENT_EFFORT?: string;
  /** The video model everyone's product ads are filmed with (server/ad.ts): minimax (default), heygen, seedance or seedance-25. */
  AD_MODEL?: string;
  /** `off`: the assistant's replies are sent whole, not as they are written. */
  AGENT_STREAM?: string;
  /** The model that writes scripts and plans their pictures (default: server/ai.ts DEFAULT_WRITER_MODEL). */
  WRITER_MODEL?: string;
  /** The text model for sound and clip choices, and for scripts when the writer's model fails. */
  TEXT_MODEL?: string;
  /** Multimodal model that suggests library items' details from a picture, clip frames or a part of a track (server/describe.ts). */
  DESCRIBE_MODEL?: string;
  FAL_KEY?: string;
  /** HeyGen: on-screen presenters (avatars lip-synced to the narration; server/providers/heygen.ts). */
  HEYGEN_API_KEY?: string;
  /** A scheduling page (Cal.com, Calendly…) where customers book a call for credits (server/calls.ts). */
  CALL_BOOKING_URL?: string;
  /** fal model for scene pictures: GPT Image 2.5 Flare by default, or its Sunburst variant, "fal-ai/nano-banana-2" or "fal-ai/flux/schnell". */
  FAL_IMAGE_MODEL?: string;
  /** GPT Image 2.5's quality: low, medium, high (default), xhigh or max. */
  FAL_IMAGE_QUALITY?: string;
  /** The model scenes are brought to life with: "kling" (default), "minimax-h3" or "flux-3-max" (server/providers/fal.ts). */
  FAL_CLIP_MODEL?: string;
  /** More clip models administrators can choose per scene to compare them (comma-separated; Kling is always offered). */
  FAL_CLIP_MODEL_ADMIN?: string;
  /** The Seedance endpoint on fal an ad in one shot is filmed with (shared/ad.ts), when not the default. */
  FAL_AD_ONE_SHOT_MODEL?: string;
  /** Later pictures of a video drawn from its first as a reference (server/providers/fal.ts); "off" to stop it. */
  FAL_REFERENCE_MODEL?: string;
  ELEVENLABS_API_KEY?: string;
  /** Voice cloning: how many cloned voices the ElevenLabs account has room for, for all customers together (unset or 0: off). */
  VOICE_CLONES?: string;
  /** Sound effects made with videos for everyone per day (server/sounds.ts; default 40, 0 switches it off). */
  SOUND_AUTO_DAILY?: string;
  /** YouTube uploads (videos.insert calls) a day Google allows the project, 100 by default: the quota warning follows it. */
  YOUTUBE_UPLOADS_DAILY?: string;
  /** 32 random bytes, base64: encrypts social OAuth tokens at rest. */
  TOKEN_ENCRYPTION_KEY?: string;
  TIKTOK_CLIENT_KEY?: string;
  TIKTOK_CLIENT_SECRET?: string;
  /**
   * The networks everyone can connect, comma-separated ("tiktok,youtube,instagram"). Unset, only administrators can, and
   * everyone else sees "Coming soon" (server/accounts.ts).
   */
  SOCIAL_OPEN?: string;
  /** "true" once TikTok has audited the app: videos post straight to the profile instead of arriving as drafts. */
  TIKTOK_DIRECT_POST?: string;
  INSTAGRAM_APP_ID?: string;
  INSTAGRAM_APP_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}
export type DbUser = {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  verified: number;
  created_at: number;
  stripe_customer: string | null;
  /** The affiliate this account signed up through (migrations/0009_growth.sql). */
  referred_by?: string | null;
};
export type ContextVars = { user: DbUser; session: string };
export type App = { Bindings: Env; Variables: ContextVars };
export const now = () => Math.floor(Date.now() / 1000);
/** Durations in seconds, matching now(). */
export const MINUTE = 60, HOUR = 3600, DAY = 86400;
export const MB = 1024 * 1024, GB = 1024 * MB;
export const uid = () => crypto.randomUUID();
/** The operator details the legal pages need before registrations and payments open. */
export function ready(e: Env) {
  return !!(e.COMPANY_NAME && e.CONTACT_EMAIL && e.SITE_URL);
}
export const mediaEnabled = (e: Env) => e.MEDIA_ENABLED === "true";
