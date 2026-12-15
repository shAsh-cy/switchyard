import { useState, type SyntheticEvent } from "react";
import { mutationTable } from "../../engine/model/mutationTable.ts";
import { MUTATIONS, PROFILES, isMutationName, isProfile, parseSeed, profileDescriptions, type MutationName, type Profile } from "../../engine/sim/params.ts";
import type { ReplayRequest } from "../../engine/sim/engine.ts";
import { Button, Select, TextInput } from "../components/index.ts";
import { useStore } from "../hooks.ts";
import { useServices } from "../services.ts";

export interface RunControlsProps {
  readonly initial: ReplayRequest | null;
  readonly busy: boolean;
  readonly onRun: (req: ReplayRequest) => void;
  readonly onShare: () => void;
  readonly shareLink: string | null;
  readonly copied: boolean;
}

const titles = new Map(mutationTable.mutations.map((m) => [m.id, m.title]));

export const SEED_INPUT_ID = "seed-input";

/** Why the run form is disabled when WebAssembly failed: only the bundled stories can be replayed. */
export const RUN_UNAVAILABLE = "Seed, Fault profile, Mutation, and Run need the WebAssembly simulator, which did not load. Pick a bundled story above to replay it.";

export function RunControls({ initial, busy, onRun, onShare, shareLink, copied }: RunControlsProps) {
  const [seed, setSeed] = useState(initial?.seed.toString() ?? "1");
  const [profile, setProfile] = useState<Profile>(initial?.profile ?? "calm");
  const [mutation, setMutation] = useState<MutationName | "none">(initial?.mutations[0] ?? "none");
  const parsed = parseSeed(seed);
  // Without WebAssembly the form could only fail; it is shown disabled with the reason instead.
  const failed = useStore(useServices().engine.status).state === "wasm-failed";

  const submit = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (parsed === null || failed) return;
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
        aria-describedby={failed ? "seed-help run-unavailable" : "seed-help"}
        disabled={failed}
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
        disabled={failed}
        aria-describedby={failed ? "run-unavailable" : undefined}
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
        disabled={failed}
        aria-describedby={failed ? "run-unavailable" : undefined}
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
      <Button type="submit" variant="secondary" icon="play" disabled={parsed === null || busy || failed} aria-describedby={failed ? "run-unavailable" : undefined} data-testid="run">
        {busy ? "Running" : "Run"}
      </Button>
      {/* The same action and name as the freeze card's. */}
      <Button icon="copy" onClick={onShare} data-testid="share">
        Copy link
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
      {failed && <p id="run-unavailable" className="w-full text-sm text-muted" data-testid="run-unavailable">{RUN_UNAVAILABLE}</p>}
      {parsed === null && !failed && <p className="w-full text-sm text-violation" role="alert">Enter a whole number seed from 0 to 18446744073709551615.</p>}
    </form>
  );
}
