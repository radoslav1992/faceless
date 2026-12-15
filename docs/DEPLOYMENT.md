# Deployment

Hookstreak Shorts deploys as one Cloudflare Worker (`faceless`, with its static assets) plus a container image for the
renderer. `npm run deploy` builds the client and runs `wrangler deploy`, which also publishes the renderer image
(Docker must run where it does), creates the Workflows and sets the cron.

**From GitHub** (`.github/workflows/deploy.yml`): every push to `main` runs the CI checks, then `wrangler deploy
--containers-rollout=immediate` on a GitHub runner, whose Docker builds the renderer image; **Actions → Deploy → Run
workflow** deploys by hand. It needs two repository secrets (**Settings → Secrets and variables → Actions**):

- `CLOUDFLARE_ACCOUNT_ID`: the account ID (Workers & Pages overview, or the ID in the dashboard's address).
- `CLOUDFLARE_API_TOKEN`: an API token (**My Profile → API Tokens → Create Token → Edit Cloudflare Workers**) for this
  account and the site's zone; add **Account → Containers → Edit** where the form offers it.

Cloudflare's Workers Builds (connected in the Worker's **Settings → Build**) have no Docker, so they can only deploy
the Worker (`npx wrangler deploy --containers-rollout=none`), never a new renderer. With the GitHub deploy in place,
disconnect them (or leave them: they deploy the same Worker code and never touch the containers). A Worker that is
newer than its renderer refuses videos whose sound effects the renderer didn't mix (`RENDERER_OUTDATED`, refunded)
rather than delivering them without.

## 1. Cloudflare resources

**Workers Paid** is required (Containers, and the 120 s CPU limit in `wrangler.jsonc`).

| Resource | Binding | How to create |
| --- | --- | --- |
| D1 database `faceless` | `DB` | Created (Western Europe); its `database_id` is in `wrangler.jsonc` and `0001_initial.sql` is applied. On another account: `npx wrangler d1 create faceless` and put the printed ID there |
| R2 bucket `faceless-media` (private) | `MEDIA` | Created (location: Eastern North America). On another account: `npx wrangler r2 bucket create faceless-media --location weur` |
| Workflows `faceless-content` (`ContentGeneration`) and `faceless-publish` (`Publication`) | `CONTENT`, `PUBLISH` | Created by `wrangler deploy` |
| Container `DemoRecorder` (`recorder/Dockerfile`, up to 2 instances of `standard-4`, each recording one product demo and then stopping) | `DEMO_RECORDER` (Durable Object, migration `recorder-v1`) | Built and pushed by the same deploy (Docker pulls `mcr.microsoft.com/playwright`). Without it product demos are refused; nothing else needs it |
| Container `MediaRenderer` (`renderer/Dockerfile`, up to 3 instances of `standard-2`, each rendering one job at a time) | `MEDIA_RENDERER` (Durable Object, migration `renderer-v1`) | Enable Containers on the account; `wrangler deploy` builds and pushes the image. The first rollout takes a few minutes |
| Workers AI | `AI` | Nothing to create; scripts and picture descriptions run on `WRITER_MODEL` (default `google/gemini-4-carbon`), sound and clip choices on `TEXT_MODEL` (default `openai/gpt-6-luna`) |
| Email Sending | `EMAIL` | Onboard the domain in Cloudflare Email, then add `"allowed_sender_addresses": ["hello@your-domain"]` to the `send_email` entry in `wrangler.jsonc` |
| Cron `* * * * *` | – | Set by `wrangler deploy` (`triggers` in `wrangler.jsonc`) |
| Turnstile widget | – | Create one for the domain; set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` |

Apply the schema once, and again whenever a file lands in `migrations/` — before the code that needs it is deployed
(`0002_clips.sql` lets a long video be transcribed for credits, a run of kind `speech`, and indexes clips by their
video; `0003_voices.sql` creates the narration voices managed in Admin → Voices, with the twelve voices offered
before; `0004_library.sql` rebuilds `library_items` with its rows to add pictures, descriptions and the AI mark;
`0005_style_examples.sql` creates each style's example video, `0006_example_previews.sql` adds the columns of their
short previews, `0007_library_categories.sql` the library's genre or category, `0008_avatars.sql` the presenters'
avatars managed in Admin → Presenters, `0009_growth.sql` the affiliate program and calls for credits,
`0010_tiktok_drafts.sql` marks posts sent to TikTok as drafts, `0011_youtube_data.sql` adds when a YouTube channel's
details were last read and the creator's "made for kids" answer, and `0012_sound_effects.sql` rebuilds `library_items`
with its rows to add sound effects; the code already running keeps working on each):

```sh
npm run db:remote     # wrangler d1 migrations apply faceless --remote
npx wrangler d1 migrations list faceless --remote   # nothing left to apply
```

Or without a computer signed in to Cloudflare: GitHub → Actions → **Migrate** → Run workflow does the same with the
Deploy secrets (the token needs D1 edit access) and lists what is left before and after. It only runs by hand, so
each migration is still applied at the moment its note below says.

`0014_unfinished_indexes.sql` adds two small indexes (videos still being made or failed, files not ready) so the
per-minute publishing and the five-minute and hourly maintenance stop reading every video and file. It only adds
indexes, so it is safe to apply before or after deploying the code: apply it with the same `npm run db:remote`.

`0015_series_character.sql` adds where a series keeps its main character's drawing (two columns and a trigger that
deletes the drawing with its series). Also safe before or after the code: until it is applied each episode draws its
own character, as before, and a warning `Series character not kept` is logged per episode.

`0016_voice_clones.sql` adds customers' cloned voices (three tables and two triggers). The code works without it
while voice cloning is off; apply it before setting `VOICE_CLONES`. Before turning cloning on, have the terms' and
privacy policy's "Cloned voices" passages checked for the places you sell in: a voice clone is personal data, and
some laws treat a voiceprint as biometric data.

`0017_agent.sql` adds the assistant's chats, messages, drafts and skills (four tables). The code works without it:
until it is applied the assistant answers "The assistant isn't set up on this site yet" and nothing else changes.

- **R2**: add a lifecycle rule to *abort incomplete multipart uploads after 1 day*. Do **not** add an object-expiry
  rule; the app deletes its files itself.
- **Renderer image**: Python 3.12 on Debian bookworm with its FFmpeg (libass, x264) and Noto fonts, plus the bundled
  caption fonts. It also installs OpenCV and downloads the YuNet face model at a fixed commit, checked against its
  SHA-256, so the build needs network access to `media.githubusercontent.com`. Each `standard-2` instance runs one
  render at a time.
- **Domain**: `hookstreak.app` is the public address, with `SITE_URL=https://hookstreak.app` and
  `CONTACT_EMAIL=hello@hookstreak.app` in `vars`. `www.hookstreak.app`, `hookstreak.com` and `www.hookstreak.com` are
  custom domains in `routes` too, and redirect to it. A domain belongs to one Worker at a time. All four used to be the
  ad-app Worker's. A deploy from CI runs without a terminal, so wrangler moves a custom domain from another Worker
  without asking. That cuts both ways: ad-app's `wrangler.jsonc` must not list them, or its next deploy (Workers Builds)
  takes them back. If one still shows under ad-app's Domains & Routes, remove it there. hookstreak.app has Email Sending
  onboarded in Cloudflare (mail goes out from `hello@hookstreak.app`), and Email Routing forwards mail sent to that
  address (replies, and the contact address on the legal pages) to the operator's inbox. `allowed_sender_addresses` also
  keeps `hello@hookstreak.com` for a dashboard `EMAIL_FROM` that still names it; change `CONTACT_EMAIL`, `EMAIL_FROM`
  and the allowed senders together. The Worker sends every other host (except `*.workers.dev` and localhost) to the same
  path on `SITE_URL` (308). `SITE_URL` must be the public `https` origin: the renderer downloads only from it, and OAuth
  redirect URIs and the providers' input links are built from it.
- **The domain's security settings** must let machines read the capability links: the renderer, fal, TikTok and
  Instagram download `/api/render-inputs/`, `/api/upload-inputs/` and `/api/publish-media/` (each link
  carries its own token). A challenge there fails every video with "A file in this post couldn't be loaded". Keep Bot
  Fight Mode off (it can't be skipped per path on the Free plan), and add a WAF custom rule *URI Path starts with*
  those three paths → *Skip* Browser Integrity Check and Security Level. The renderer introduces itself as
  `MediaRenderer/1.0` (Python's default user agent is refused by Browser Integrity Check). Security → Events shows
  any request the zone blocked or challenged.
- `keep_vars` is on: variables and secrets set in the dashboard survive deploys. Keep switches, secrets and private
  values (`ADMIN_EMAILS`) in the dashboard.

## 2. Variables and secrets

Set these in Workers → Settings → Variables and Secrets (or `npx wrangler secret put NAME`). These are all the names
the Worker reads (`Env` in `server/types.ts`); `.dev.vars.example` lists them for local development.

| Name | Kind | Purpose |
| --- | --- | --- |
| `SITE_URL` | text | Public `https` origin. Canonical host, Origin check, OAuth redirect URIs, capability links, the renderer's only download origin |
| `COMPANY_NAME`, `COMPANY_ADDRESS`, `CONTACT_EMAIL` | text | Operator shown on the legal pages and in confirmation e-mails. `COMPANY_NAME`, `CONTACT_EMAIL` and `SITE_URL` are required before sign-ups and payments open |
| `EMAIL_FROM` | text | Sender address (defaults to `CONTACT_EMAIL`); must be an allowed sender of the `EMAIL` binding |
| `ADMIN_EMAILS` | text | Comma-separated. Confirmed accounts with these addresses are administrators; the first 10 valid addresses get the operations e-mail, and all get contact-form messages |
| `REGISTRATION_ENABLED` | text | `true` opens sign-ups |
| `BILLING_ENABLED` | text | `true` opens checkout and credit packs, and turns on reconciliation and contract e-mails |
| `MEDIA_ENABLED` | text | `true` turns on making videos (AI generation and rendering) and the series autopilot |
| `APP_ENV` | text | `development` lets sign-ups work without Turnstile. Local only |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | text / secret | Bot checks on sign-up, the contact form and repeated failed sign-ins. Sign-ups refuse without the secret outside development |
| `TRIAL_HASH_SECRET` | secret | Long random string: keys the HMAC that makes the free trial once per mailbox |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | secret | Stripe API key and the webhook endpoint's signing secret |
| `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_DAILY`, `STRIPE_PRICE_DOUBLE`, `STRIPE_PRICE_STUDIO` | text | Monthly price IDs (section 3) |
| `STRIPE_PRICE_STARTER_YEARLY`, `STRIPE_PRICE_DAILY_YEARLY`, `STRIPE_PRICE_DOUBLE_YEARLY`, `STRIPE_PRICE_STUDIO_YEARLY` | text | Yearly price IDs (section 3) |
| `STRIPE_AUTOMATIC_TAX` | text | `true` when Stripe Tax is set up: tax, tax ID collection and a required billing address at checkout |
| `AD_MODEL` | text | Optional: the video model everyone's product ads are filmed with: `minimax` (default), `heygen` (needs `HEYGEN_API_KEY`), `seedance` or `seedance-25`. Administrators choose among all of them in the form |
| `AGENT_MODEL` | text | Optional model of the assistant (default `anthropic/claude-sonnet-5.5`), asked in Anthropic's Messages shape through Workers AI |
| `AGENT_EFFORT` | text | Optional: how hard the assistant's model thinks: `low` (default), `medium` or `high` |
| `AGENT_STREAM` | text | Optional: `off` sends the assistant's replies whole instead of as they are written |
| `WRITER_MODEL` | text | Optional model that writes scripts and plans their pictures (default `google/gemini-4-carbon`). A `google/` model is asked in Google's request shape, any other in the Responses API's |
| `TEXT_MODEL` | text | Optional model for sound and clip choices, and for a script the writer's model could not write (default `openai/gpt-6-luna`) |
| `DESCRIBE_MODEL` | text | Optional multimodal model (images and audio) that fills in library items' details in Admin → Library (default `google/gemini-4-argon`) |
| `FAL_KEY` | secret | AI pictures (`openai/gpt-image-2.5/flare/text-to-image`) and clips: `fal-ai/kling-video/v2.5-turbo/standard/image-to-video` at regular quality (720p) and `…/pro/image-to-video` at high quality (1080p) |
| `FAL_IMAGE_MODEL` | text | Optional picture model: `openai/gpt-image-2.5/sunburst/text-to-image`, `fal-ai/nano-banana-2`, `google/nano-banana-2.1` (it then draws the scene pictures too, with `google/nano-banana-2.1/edit`, unless `FAL_REFERENCE_MODEL` says otherwise) or `fal-ai/flux/schnell` (cheapest); anything else uses the default |
| `FAL_CLIP_MODEL` | text | Optional: the model scenes are brought to life with, for everyone. `kling` (default: Kling 2.5 Turbo, Standard 720p at regular quality and Pro 1080p at high), `minimax-h3` (MiniMax H3 at 768P, about $0.06/s on fal), `flux-3-max` (FLUX 3 Max, 720p or 1080p, $0.0425/s on fal's launch offer until Nov 7, 2026, then about $0.17/s at 720p) or `heygen-video-1` (HeyGen Video 1 through `HEYGEN_API_KEY`, not fal: the scene's picture as the first frame, 768p at regular quality, $0.018/s or $0.09 a 5-second clip, and 1080p at high, $0.04/s or $0.20, each clip as long as its scene is on screen, from 5 s up to the 5 or 10 s chosen; HeyGen's launch promotion takes 50–60% off until Nov 30, 2026; a clip HeyGen fails to make is asked for once more, and made with Kling when HeyGen can't make it after all, so the video is still made; without the key it falls back to Kling). Credits stay 1 (regular) and 2 (high) per 5 s whatever the model, so check its price against them. Their own sound is never played. The Privacy Policy's HeyGen row covers clips (their scene descriptions and pictures), so `heygen-video-1` can be everyone's model |
| `FAL_CLIP_MODEL_ADMIN` | text | Optional: more clip models administrators (`ADMIN_EMAILS`) can choose per scene in the editor to compare them, comma-separated (e.g. `minimax-h3,flux-3-max,heygen-video-1`; `heygen-video-1` only with `HEYGEN_API_KEY`). Kling and everyone's model are always offered; customers never see the choice, and a model taken off the list stops being used |
| `FAL_AD_ONE_SHOT_MODEL` | text | Optional: another Seedance reference-to-video endpoint on fal for product ads filmed in one shot (`shared/ad.ts`), e.g. `bytedance/seedance-2.5/flash/reference-to-video`. `bytedance/seedance-2.0/fast/reference-to-video` unless set. |
| `FAL_REFERENCE_MODEL` | text | Optional: the model a video's scene pictures are drawn with from its reference sheets (its characters, and each place shown twice), so the scenes keep the same characters, colours, style and places. Default `fal-ai/nano-banana-2/edit`, or `google/nano-banana-2.1/edit` when `FAL_IMAGE_MODEL` is `google/nano-banana-2.1` (another Nano Banana edit endpoint works, e.g. `fal-ai/nano-banana-pro/edit`); `off` draws every picture from its text alone |
| `FAL_IMAGE_QUALITY` | text | Optional GPT Image 2.5 quality: `low`, `medium`, `high` (default), `xhigh` or `max`. Each step up costs more per picture |
| `ELEVENLABS_API_KEY` | secret | Narration (`eleven_v4` with timestamps), forced alignment, and Scribe v3 transcription of uploads (the files are uploaded to ElevenLabs from storage, so nothing there depends on ElevenLabs reaching `SITE_URL`). Admin → Voices lists the account's voices to import, so the key needs the Voices read permission (and Text to Speech, Speech to Text, Forced Alignment, and Sound Effects for Admin → Library's **Make a sound effect**). A key without Speech to Text shows as `SPEECH_PERMISSION` under Admin → Operations |
| `VOICE_CLONES` | text | Optional: turns voice cloning on, and says how many cloned voices customers may have together (for example `25`). Unset or `0`: off. Every clone takes one of the ElevenLabs account's voice slots (30 on Creator, 160 on Pro; library voices take none), and the ElevenLabs plan must include Instant Voice Cloning. The app asks the account what is really free (Admin → Voices shows it) and never promises more than that, whatever this says; for that, and for the credits shown there, the API key needs the **User: read** permission. Apply `0016_voice_clones.sql` first. Plans say how many each customer may have (`voices` in `shared/plans.ts`: one on Pro and Studio). |
| `SOUND_AUTO_DAILY` | text | Optional: how many sound effects may be made with ElevenLabs for videos a day, for everyone, when a scene needs a sound the library lacks (default 40, at most 6 a person; each is billed to the ElevenLabs account, about 20–40 credits a second, and waits for review in Admin → Library). `0` switches it off |
| `CALL_BOOKING_URL` | text | Optional. The https scheduling page (Cal.com, Calendly…) where customers book a 15-minute call for 30 credits; the app fills in their name and email. Without it the offer isn't shown |
| `HEYGEN_API_KEY` | secret | Optional. On-screen presenters: HeyGen API v3 lip-syncs an avatar to the video's ElevenLabs voice (Avatar IV for regular quality, Avatar V for high), and Admin → Presenters lists HeyGen's stock avatars and links the account's own. HeyGen reads the voice through a capability link on `SITE_URL`. Without it presenters aren't offered. The account's API credits pay for each presenter video (about $0.04 a second with Avatar IV, $0.12 with Avatar V). The same key makes HeyGen Video 1 clips when `FAL_CLIP_MODEL` or `FAL_CLIP_MODEL_ADMIN` names `heygen-video-1` (a paid API key; HeyGen's copy of each clip is deleted once ours is saved) |
| `TOKEN_ENCRYPTION_KEY` | secret | `openssl rand -base64 32`. Seals OAuth tokens (AES-256-GCM) and signs API download links. Never change it once accounts are connected |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | secret | TikTok app (section 4) |
| `SOCIAL_OPEN` | text | The networks everyone can connect, comma-separated (`tiktok,youtube,instagram`). Unset, only administrators (`ADMIN_EMAILS`) can, and everyone else sees "Coming soon" on the Channels page, in the series wizard and where videos are posted. Add a network once its review is through; no deploy needed |
| `TIKTOK_DIRECT_POST` | text | `true` once TikTok has audited the app for Direct Post: videos then post straight to people's profiles. Unset (the default), they go to people's TikTok inbox as drafts, which they post in the TikTok app. People connected in one mode reconnect after a switch (the permission differs) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secret | Google OAuth client for YouTube (section 4) |
| `YOUTUBE_UPLOADS_DAILY` | text | Optional: the YouTube uploads a day Google allows the API project (default 100). Administrators are e-mailed at 80% of it; set it to the new number whenever Google raises the quota |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | secret | The Instagram app ID and secret of the Meta app (section 4) |

A network without its credentials (or without `TOKEN_ENCRYPTION_KEY`) shows as not available in Channels. Admin →
Overview shows which of these are configured.

## 3. Stripe

1. **Products and prices.** Create one product per paid plan, each with two recurring **USD** prices, and put the
   price IDs into these variables. The checkout refuses a price that is inactive or whose currency, amount or interval
   doesn't match `shared/plans.ts` (interval count 1).

   | Plan | Monthly price | Variable | Yearly price | Variable | Credits a month |
   | --- | --- | --- | --- | --- | --- |
   | Starter | $19 / month | `STRIPE_PRICE_STARTER` | $190 / year | `STRIPE_PRICE_STARTER_YEARLY` | 30 |
   | Creator | $35 / month | `STRIPE_PRICE_DAILY` | $350 / year | `STRIPE_PRICE_DAILY_YEARLY` | 60 |
   | Pro | $59 / month | `STRIPE_PRICE_DOUBLE` | $590 / year | `STRIPE_PRICE_DOUBLE_YEARLY` | 120 |
   | Studio | $149 / month | `STRIPE_PRICE_STUDIO` | $1,490 / year | `STRIPE_PRICE_STUDIO_YEARLY` | 350 |

   A subscription's plan is recognised by these IDs, or by a price's lookup key or `metadata.plan` set to `starter`,
   `daily` (Creator), `double` (Pro) or `studio`. Checkout allows promotion codes. Name the products like the plans
   (Starter, Creator, Pro, Studio): Checkout, receipts and the billing portal show the product's name.
2. **Credit packs need no products.** They are one-time Checkout payments with inline `price_data`
   (`creditPacks` in `shared/plans.ts`): 10 credits for $8, 40 for $28 and 150 for $90, named "N credits — Hookstreak Shorts".
3. **Webhook.** Add an endpoint at `${SITE_URL}/api/billing/webhook` with these events and put its signing secret into
   `STRIPE_WEBHOOK_SECRET`:
   - `checkout.session.completed` and `checkout.session.async_payment_succeeded`
   - `customer.subscription.created`, `customer.subscription.updated` and `customer.subscription.deleted`
   - `invoice.paid` and `invoice.payment_failed`
   - `charge.refunded` and `charge.dispute.created`
4. **Customer Portal.** Allow cancellations, payment method updates and plan changes between the four products and both
   intervals. For a plan change the app opens the portal's plan-change confirmation, and the portal's start page when
   that flow is not available.
   - Let plan changes **prorate** (charge and credit the difference): the app gives an upgraded month only the unused
     share of the new plan's extra credits, and after a change between monthly and yearly billing (Stripe starts a new
     period at once and pays back the unused time) it rolls over only the plan credits of the time that was paid for.
   - Apply **downgrades at the end of the billing period** (schedule them, with the conditions "decreasing amount" and
     "shorter interval", `schedule_at_period_end` in the API), so a move from yearly to monthly billing waits too.
     Applied at once, an upgrade followed by a downgrade within one period pays back money for credits already spent,
     and the app can't take spent credits back.
5. **Tax (optional).** With Stripe Tax set up, set `STRIPE_AUTOMATIC_TAX=true`.
6. Withdrawals need nothing else: a first checkout asks for the express request to start at once (repeated on Stripe's
   page, confirmed by e-mail), and refunds for withdrawals are made from Admin → Billing with the same secret key
   ([OPERATIONS.md](OPERATIONS.md)).

## 4. Social apps

Each network calls back to `${SITE_URL}/api/accounts/callback/<platform>`, with the platform IDs `tiktok`, `youtube`
and `instagram`. Register exactly these redirect URIs. The connection's state is single-use, valid for 10 minutes and
bound to the person who started it. Review and audit steps per network: [SOCIAL.md](SOCIAL.md).

| Network | App | Redirect URI | Scopes |
| --- | --- | --- | --- |
| TikTok | developers.tiktok.com app with Login Kit and the Content Posting API (Upload for drafts; Direct Post once audited); `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` | `${SITE_URL}/api/accounts/callback/tiktok` | `user.info.basic` and `video.upload` (drafts), or `user.info.basic`, `video.publish` and `video.list` (with `TIKTOK_DIRECT_POST=true`) |
| YouTube | Google Cloud project with the YouTube Data API v3 enabled, an OAuth consent screen and an OAuth client of type *Web application*; `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | `${SITE_URL}/api/accounts/callback/youtube` | `https://www.googleapis.com/auth/youtube.upload`, `https://www.googleapis.com/auth/youtube.readonly` |
| Instagram | Meta app with the Instagram product, *Instagram API with Instagram login* (business login); `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET` are the Instagram app's ID and secret, not the Facebook app ID | `${SITE_URL}/api/accounts/callback/instagram` | `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights` |

- **TikTok** uses PKCE. Videos are uploaded as files in chunks, so no URL ownership check is needed for them. By
  default they go to the person's TikTok inbox as drafts (no audit needed beyond the app review); with
  `TIKTOK_DIRECT_POST=true` they post directly, which an app TikTok hasn't audited may only do privately, to private
  accounts. `video.list` reads the stats of directly posted videos.
- **YouTube** asks for offline access with a consent prompt (for a refresh token) and PKCE. A Google account without a
  YouTube channel cannot connect, nor can people who untick the upload scope. The read scope reads the channel when
  it connects and the videos' stats. Check that the project's YouTube Data API quota covers your daily uploads.
- **Instagram** posts Reels to professional (business or creator) accounts only. Instagram fetches each video from
  `SITE_URL` (`/api/publish-media/…`), so the site must be reachable over https. Long-lived tokens last 60 days and are
  renewed by maintenance in their last 10.

## 5. Content library (as an admin)

Sign in with an address in `ADMIN_EMAILS` (confirmed), open **Admin → Library** and upload (each file up to 50 MB,
pictures up to 20 MB and sound effects 10 MB; clips and tracks half a second to 10 minutes, sound effects 0.2 to 30
seconds; at most 4096 px a side; length, size and a thumbnail are made in the browser), make a sound effect with
ElevenLabs (**Make a sound effect**), or **Add from my media**: your own uploads, and the AI pictures and clips made for
your videos, copied with their name, their prompt as the description and the AI mark. Give each item a description
and tags: people search the library by name, description and tag. Mark what was made with AI (videos using it are
then disclosed as AI-made when they're posted).

- **Music**: tracks licensed for commercial use, tagged with the moods series choose from: `calm`, `upbeat`,
  `inspiring`, `dark`, `epic`, `mysterious`, `playful`, `ambient`. The writer picks a track whose tags include the
  series' mood (any track for "auto", and any when no track has that mood). Without music in the library, videos have
  none.
- **Clips**: short vertical clips (tags such as `satisfying`, `gameplay-style`, `parkour`, `cooking`, `nature`,
  `city`). Storytime loops one behind the whole video, and any scene can use one. Without an active clip, storytime
  videos get AI pictures instead.
- **Pictures**: vertical stills any scene can show (with the same slow zoom or pan as AI pictures), for example the
  best AI pictures of your own videos, so people can reuse them instead of paying for new ones.
- **Sound effects**: short sounds licensed for commercial use, or made with ElevenLabs in **Make a sound effect**: pick
  an idea or write a description (0.5 to 30 seconds), listen to the take, make another until it's right and **Save to
  library** the ones you keep (each take is billed to the ElevenLabs account, about 20–40 credits a second, and needs
  the key's Sound Effects permission; unsaved takes are gone when you leave the page). Takes are made with Sound
  Effects v3 when the ElevenLabs account has it (it's in limited access) and with v2 otherwise; each take says which. A few of category
  `Transition` (whooshes, swooshes): new videos get one of them at random on every scene change. The others (fire,
  waves, a crowd, an explosion, a door) are what the writer gives the scenes you would hear, at most one scene in
  three. Without sound effects in the library, videos have none. They are mixed in the container, so videos with them
  need this version's renderer image: the GitHub deploy (or `npm run deploy` where Docker runs) publishes it, Workers
  Builds don't; until it is out such videos fail with `RENDERER_OUTDATED` and are refunded.

Switching an item off removes it from new videos; videos already made keep their render. You need the rights to
everything you upload, including permission for every person shown.

## 6. Go-live checklist

1. Create the resources (section 1; the D1 database and the R2 bucket already exist), then `npm run db:remote` for any migration newer than `0001_initial.sql`.
2. Set the variables and secrets (section 2): at least `SITE_URL`, `COMPANY_NAME`, `COMPANY_ADDRESS`, `CONTACT_EMAIL`,
   `ADMIN_EMAILS`, `TRIAL_HASH_SECRET`, `TOKEN_ENCRYPTION_KEY` and Turnstile; add the custom domain and the allowed
   sender address in `wrangler.jsonc`.
3. Deploy, then check `GET /api/health` (`{"ok":true}`) and point an uptime monitor at it.
4. Check e-mail deliverability (SPF, DKIM, DMARC; [OPERATIONS.md](OPERATIONS.md)).
5. Set `FAL_KEY` and `ELEVENLABS_API_KEY`, wait for the renderer image to roll out, then set `MEDIA_ENABLED=true`.
   For on-screen presenters, also set `HEYGEN_API_KEY` and add avatars in Admin → Presenters (optional).
6. Fill the library: music for every mood, a few clips and pictures, each with a description (section 5).
7. Configure Stripe (section 3) and set `BILLING_ENABLED=true`.
8. Configure the social apps (section 4) and start their reviews.
9. Set `REGISTRATION_ENABLED=true`, last.
10. **Smoke test** with real keys, before announcing:
    1. Sign up and confirm the email.
    2. Create a video from a style in Create: draft, edit a scene, check the price, make it; it renders with subtitles,
       music and a cover, and carries the trial watermark.
    3. Start a series in review mode: its first episode is made at once and e-mailed; approve it.
    4. Connect one account per network and post a test video (privately on TikTok and YouTube).
    5. Buy a monthly and a yearly plan in Stripe test mode; check the confirmation e-mail and the credits.
    6. Buy a credit pack, refund it in Stripe, and check the credits are taken back.
    7. Withdraw a plan from Admin → Billing (the refund shows in Stripe) and give yourself a free plan for a month.
    8. Create an API key, call `GET /api/v1/me`, make a video through `/api/v1/videos` or the MCP server, and download
       it from the signed link.
    9. On a paid plan, upload a podcast over 10 minutes on the Clips page, find clips in it (check the credits charged
       for its transcription), make one clip of two people talking with "Speaker focus" (check the crop cuts to
       whoever talks) and one with "Two speakers", and post one. Import a video from a Dropbox and a Google Drive
       link, and check that a YouTube link is refused with its explanation.

## Known limits

- **Tested with mocks only**: the AI providers, the social networks (publishing and stats) and Stripe are covered by
  tests with mocked responses. Try each with live keys before launch.
- **Renderer**: the image uses Debian bookworm's FFmpeg 5.1; the renderer test runs on the FFmpeg of the CI runner.
- **Social platform review**: each network has review steps; until TikTok audits the app, posts can only go to
  private accounts.
- **Credit estimates**: a new video is charged by its script's estimated length (about 15 characters a second) before
  it is spoken; an owner's recording by its real length.
- **Clips of long videos**: each clip's tracking and render download the whole source video into a container (up to
  2 GB); a batch of clips of a two-hour stream moves that file once per clip. Faces are found with OpenCV's YuNet and
  the speaker is the face whose lips move while the transcript says someone talks: a speaker turned away from the
  camera, off screen or very small is not followed (the crop stays where it was), and videos transcribed before
  speakers were told apart only know when someone talks, not who.
- **Imports from links**: a video can be imported from a direct link to the file or a Dropbox or Google Drive share
  link (`server/imports.ts`). Links to YouTube and other video platforms are refused with what to do instead (the app
  never downloads from YouTube: its terms and the YouTube API Services policies don't allow it). Google Drive may answer large files with a page instead of the file for some
  accounts; such imports fail with a clear message and the file can still be uploaded.
- **Legal pages**: the terms and privacy policy are a starting point; have them reviewed for your business and
  markets, in particular the withdrawal section (14 days, refund less the used share of the period's credits) and the
  retention periods ([PRIVACY.md](PRIVACY.md)).
