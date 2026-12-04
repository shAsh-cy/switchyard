import { useState, type SyntheticEvent } from "react";
import mutationsTable from "../../gen/mutations.json";
import { MUTATIONS, PROFILES, isMutationName, isProfile, parseSeed, profileDescriptions, type MutationName, type Profile } from "../../engine/sim/params.ts";
import type { ReplayRequest } from "../../engine/sim/engine.ts";
import { Button, Select, TextInput } from "../components/index.ts";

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
    <form className="flex flex-wrap items-center gap-x-3 gap-y-2" onSubmit={submit} aria-label="Run a seed">
      <TextInput
        id={SEED_INPUT_ID}
        label="Seed"
        layout="inline"
        mono
        className="w-28"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        value={seed}
        aria-invalid={parsed === null}
        aria-describedby="seed-help"
        aria-keyshortcuts="/"
        onChange={(e) => {
          setSeed(e.target.value);
        }}
      />
      <span id="seed-help" className="sr-only">A whole number from 0 to 18446744073709551615. Press slash to focus this field.</span>
      <Select
        id="profile-select"
        label="Fault profile"
        layout="inline"
        value={profile}
        onChange={(e) => {
          if (isProfile(e.target.value)) setProfile(e.target.value);
        }}
      >
        {PROFILES.map((p) => (
          <option key={p} value={p} title={profileDescriptions[p]}>{p}</option>
        ))}
      </Select>
      <Select
        id="mutation-select"
        label="Mutation"
        layout="inline"
        className="max-w-[20rem]"
        title={mutation === "none" ? "No mutation" : `${mutation} ${titles.get(mutation) ?? ""}`}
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
      </Select>
      <Button type="submit" variant="primary" icon="play" disabled={parsed === null || busy} data-testid="run">
        {busy ? "Running" : "Run"}
      </Button>
      <Button icon="share" onClick={onShare} data-testid="share">
        Share
      </Button>
      {shareLink !== null && (
        <TextInput
          id="share-link"
          label={copied ? "Link copied" : "Link to this frame"}
          mono
          className="min-w-0 flex-1 basis-64"
          readOnly
          value={shareLink}
          onFocus={(e) => {
            e.target.select();
          }}
          data-testid="share-link"
        />
      )}
      {parsed === null && <p className="w-full text-sm text-violation" role="alert">Enter a whole number seed from 0 to 18446744073709551615.</p>}
    </form>
  );
}
