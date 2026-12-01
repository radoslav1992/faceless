import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Languages } from "lucide-react";
import { Modal, Spinner, useToast } from "../ui";
import { errorText, newKey, number, post, useAuth, type Video } from "../lib";
import { translatable, type StorySpec } from "../../shared/formats";
import { languages, languageName, type LanguageCode } from "../../shared/series";
import { creditsLabel } from "../../shared/credits";

/** A video's words in another language, as the server translated them (server/translate.ts). */
type Translation = { language: LanguageCode; title: string; headline: string; caption: string; hashtags: string[]; scenes: { text: string; keys: string[] }[] };
/** One language of the dialog: being translated, translated (with its price and the key its video is made under), or failed. */
type Row = { language: LanguageCode; state: "working" | "ready" | "failed" | "making" | "made"; translation?: Translation; credits?: number; key: string; problem?: string };

/** How many languages are translated at once. */
const AT_ONCE = 5;

/**
 * Translate a made video (Video page): choose languages, read each translation and its price (free), then make them.
 * Each is a new video with the same pictures and clips and the words said again in that language; it costs the new
 * voice only.
 */
export function TranslateDialog({ video, onClose }: { video: Video; onClose: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { user, refresh } = useAuth();
  const spec = video.spec as StorySpec;
  const problem = translatable(spec);
  const [chosen, setChosen] = useState<LanguageCode[]>([]);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const patch = (language: LanguageCode, change: Partial<Row>) => setRows((all) => all && all.map((r) => (r.language === language ? { ...r, ...change } : r)));
  const toggle = (code: LanguageCode) => setChosen((c) => (c.includes(code) ? c.filter((x) => x !== code) : c.length < AT_ONCE ? [...c, code] : c));

  const translate = async () => {
    setBusy(true);
    setRows(chosen.map((language) => ({ language, state: "working", key: newKey() })));
    await Promise.all(chosen.map(async (language) => {
      try {
        const r = await post<{ translation: Translation; credits: number }>(`/videos/${video.id}/translation`, { language });
        patch(language, { state: "ready", translation: r.translation, credits: r.credits });
      } catch (e) {
        patch(language, { state: "failed", problem: errorText(e) });
      }
    }));
    setBusy(false);
  };
  const ready = (rows ?? []).filter((r) => r.state === "ready");
  const total = ready.reduce((n, r) => n + (r.credits ?? 0), 0);
  const left = user ? Math.max(0, user.limit - user.used) : 0;
  const make = async () => {
    setBusy(true);
    let made = 0, failed = 0;
    // One after another: each is checked against the credits that are left when its turn comes.
    for (const r of ready) {
      patch(r.language, { state: "making" });
      try {
        await post(`/videos/${video.id}/translate`, { translation: r.translation, credits: r.credits, idempotencyKey: r.key });
        patch(r.language, { state: "made" });
        made++;
      } catch (e) {
        patch(r.language, { state: "failed", problem: errorText(e) });
        failed++;
      }
    }
    setBusy(false);
    void refresh();
    if (made && !failed) {
      toast(made === 1 ? "The translation is being made. It will be ready in a few minutes." : `${made} translations are being made. They will be ready in a few minutes.`, "good");
      navigate("/app/videos");
    }
  };
  const done = !!rows && rows.some((r) => r.state === "made");

  return (
    <Modal wide title={<><Languages size={18} aria-hidden="true" style={{ verticalAlign: -3 }} /> Translate this video</>} onClose={() => { if (!busy) onClose(); }} footer={problem ? <button type="button" className="btn" onClick={onClose}>Close</button> : !rows ? (
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!chosen.length || busy} onClick={() => void translate()}>Translate · free</button>
      </>
    ) : (
      <>
        <button type="button" className="btn" disabled={busy} onClick={() => (done ? navigate("/app/videos") : setRows(null))}>{done ? "See your videos" : "Back"}</button>
        {!done && (
          <button type="button" className="btn primary" disabled={busy || !ready.length || total > left} onClick={() => void make()}>
            {busy && <Spinner label="Working" />}{ready.length === 1 ? `Make the video · ${creditsLabel(total)}` : `Make ${ready.length} videos · ${creditsLabel(total)}`}
          </button>
        )}
      </>
    )}>
      {problem ? <p className="notice">{problem}</p> : !rows ? (
        <div className="stack">
          <p className="muted">
            Each language becomes a new video with the same pictures and clips. Its words are translated and said again by the same voice,
            and the subtitles, title and caption follow. You only pay for the new voice: you see the translation and its price before anything is made.
          </p>
          <div className="translate-grid" role="group" aria-label="Languages">
            {languages.filter(([code]) => code !== spec.language).map(([code, name]) => (
              <label key={code} className="check translate-choice">
                <input type="checkbox" checked={chosen.includes(code)} disabled={!chosen.includes(code) && chosen.length >= AT_ONCE} onChange={() => toggle(code)} />
                <span>{name}</span>
              </label>
            ))}
          </div>
          <p className="hint">{`Up to ${AT_ONCE} languages at a time. This video is in ${languageName(spec.language)}.`}</p>
        </div>
      ) : (
        <div className="stack">
          {rows.map((r) => (
            <div key={r.language} className="card translate-row">
              <div className="row between wrap" style={{ gap: 8 }}>
                <strong>{languageName(r.language)}</strong>
                {r.state === "working" && <span className="chip"><Spinner label="Translating" /> Translating</span>}
                {r.state === "making" && <span className="chip"><Spinner label="Starting" /> Starting</span>}
                {r.state === "made" && <span className="chip green">Being made</span>}
                {r.state === "ready" && <span className="chip">{creditsLabel(r.credits ?? 0)}</span>}
                {r.state === "failed" && <span className="chip red">Not made</span>}
              </div>
              {r.state === "failed" && <p className="small" style={{ marginTop: 6 }}>{r.problem}</p>}
              {r.translation && (
                <>
                  <p style={{ marginTop: 6 }} translate="no" lang={r.language}>{r.translation.title}</p>
                  <details style={{ marginTop: 6 }}>
                    <summary className="small link">Read the translation</summary>
                    <ol className="translate-lines" translate="no" lang={r.language}>{r.translation.scenes.map((s, i) => <li key={i}>{s.text}</li>)}</ol>
                  </details>
                </>
              )}
            </div>
          ))}
          {!!ready.length && !done && (
            <p className={total > left ? "notice bad" : "hint"}>
              {total > left
                ? `These cost ${creditsLabel(total)} and you have ${number(left)} left. Go back and choose fewer languages, or add credits.`
                : `You have ${number(left)} credits. You can change any line in the video's editor afterwards (new words record the voice again).`}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
