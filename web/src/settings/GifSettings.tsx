import { useEffect, useState } from "react";
import { apiFor } from "../api";
import { noteGifKey, trendingGifs } from "../gifs";
import { SavedNote } from "./ui";
import { KeyRow } from "./VoiceKeys";
import { useSaver } from "./voiceSetup";

// Settings › General › GIFs: the KLIPY key. With one, the message box gets a GIF button and the
// agent can send GIFs. The key is tried from this page, since that's where searches come from.

export function GifsGroup({ machine, machineName, agent }: { machine: string; machineName: string; agent: string }) {
  const { busy, error, saved, run } = useSaver();
  const [hasKey, setHasKey] = useState<boolean | undefined>(undefined);
  const [old, setOld] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let gone = false;
    setHasKey(undefined);
    setOld(false);
    setNote(null);
    apiFor(machine)
      .gifs()
      .then((r) => !gone && setHasKey(Boolean(r.key)))
      .catch(() => !gone && setOld(true));
    return () => {
      gone = true;
    };
  }, [machine]);

  const save = (key: string) =>
    run("save", async () => {
      setNote(null);
      const r = await apiFor(machine).setGifKey(key);
      noteGifKey(machine, r.key);
      setHasKey(Boolean(r.key));
      if (!r.key) return;
      setNote(
        await trendingGifs(r.key, { perPage: 8 }).then(
          () => ({ ok: true, text: `It works. There's a GIF button in the message box now, and ${agent} can send GIFs.` }),
          (e: Error) => ({ ok: false, text: `Saved, but a try didn't work: ${e.message}` }),
        ),
      );
    });

  return (
    <section className="st-group">
      <h3 className="st-group-h">GIFs</h3>
      <p className="st-note">
        {old
          ? `Update ${machineName}'s Resonant to use this.`
          : `For you and ${agent}, from KLIPY. Searches go from your browser straight to KLIPY, so it sees the words searched for and your internet address. ${agent} can only search while Resonant is open somewhere.`}
      </p>
      {!old && (
        <div className="st-card">
          <KeyRow
            title="KLIPY key"
            label="KLIPY key"
            howTo={
              <>
                Free, 100 searches an hour. At{" "}
                <a href="https://partner.klipy.com" target="_blank" rel="noreferrer">
                  partner.klipy.com
                </a>
                : Add Platform, then make a key under API Keys.
              </>
            }
            placeholder="Paste it here"
            machineName={machineName}
            hasKey={hasKey}
            disabled={busy !== ""}
            onSave={save}
            onForget={() => void save("")}
          />
        </div>
      )}
      <SavedNote saved={saved} error={error} />
      {note && (
        <p className={`small ${note.ok ? "mv-note" : "mv-warn"}`} role="status">
          {note.text}
        </p>
      )}
    </section>
  );
}
