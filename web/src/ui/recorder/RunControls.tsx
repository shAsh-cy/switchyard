import { useState, type SyntheticEvent } from "react";
import mutationsTable from "../../gen/mutations.json";
import { MUTATIONS, PROFILES, isMutationName, isProfile, parseSeed, profileDescriptions, type MutationName, type Profile } from "../../engine/sim/params.ts";
import type { ReplayRequest } from "../../engine/sim/engine.ts";

export interface RunControlsProps {
  readonly initial: ReplayRequest | null;
  readonly busy: boolean;
  readonly onRun: (req: ReplayRequest) => void;
  readonly onShare: () => void;
  readonly shareLink: string | null;
  readonly copied: boolean;
}

const titles = new Map(mutationsTable.mutations.map((m) => [m.id, m.title]));

export const SEED_INPUT_ID = "seed-input";

export function RunControls({ initial, busy, onRun, onShare, shareLink, copied }: RunControlsProps) {
  const [seed, setSeed] = useState(initial?.seed.toString() ?? "1");
  const [profile, setProfile] = useState<Profile>(initial?.profile ?? "calm");
  const [mutation, setMutation] = useState<MutationName | "none">(initial?.mutations[0] ?? "none");
  const parsed = parseSeed(seed);

  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (parsed === null) return;
    onRun({ seed: parsed, profile, mutations: mutation === "none" ? [] : [mutation] });
  };

  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={submit} aria-label="Run a seed">
      <div>
        <label className="label" htmlFor={SEED_INPUT_ID}>Seed</label>
        <input
          id={SEED_INPUT_ID}
          className="field num w-40"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={seed}
          aria-invalid={parsed === null}
          aria-describedby="seed-help"
          onChange={(e) => {
            setSeed(e.target.value);
          }}
        />
        <span id="seed-help" className="sr-only">A whole number from 0 to 18446744073709551615. Press slash to focus this field.</span>
      </div>
      <div>
        <label className="label" htmlFor="profile-select">Fault profile</label>
        <select
          id="profile-select"
          className="field"
          value={profile}
          onChange={(e) => {
            if (isProfile(e.target.value)) setProfile(e.target.value);
          }}
        >
          {PROFILES.map((p) => (
            <option key={p} value={p} title={profileDescriptions[p]}>{p}</option>
          ))}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="mutation-select">Mutation</label>
        <select
          id="mutation-select"
          className="field max-w-[16rem]"
          value={mutation}
          onChange={(e) => {
            const v = e.target.value;
            setMutation(isMutationName(v) ? v : "none");
          }}
        >
          <option value="none">none</option>
          {MUTATIONS.map((m) => (
            <option key={m} value={m}>{m} {titles.get(m) ?? ""}</option>
          ))}
        </select>
      </div>
      <button type="submit" className="btn btn-primary" disabled={parsed === null || busy} data-testid="run">
        {busy ? "Running" : "Run"}
      </button>
      <button type="button" className="btn" onClick={onShare} data-testid="share">
        Share
      </button>
      {shareLink !== null && (
        <div className="flex min-w-0 flex-1 basis-64 items-end gap-2">
          <div className="min-w-0 flex-1">
            <label className="label" htmlFor="share-link">{copied ? "Link copied" : "Link to this frame"}</label>
            <input
              id="share-link"
              className="field num w-full"
              readOnly
              value={shareLink}
              onFocus={(e) => {
                e.target.select();
              }}
              data-testid="share-link"
            />
          </div>
        </div>
      )}
      {parsed === null && <p className="w-full text-sm text-bad" role="alert">Enter a whole number seed from 0 to 18446744073709551615.</p>}
    </form>
  );
}
