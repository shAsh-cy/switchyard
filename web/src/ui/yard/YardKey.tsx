import { ELEMENT_TEXT, YARD_ELEMENTS } from "../../engine/model/yardLegend.ts";
import { TextButton } from "../components/index.ts";
import { useServices } from "../services.ts";

/**
 * The key to the yard, opened from the recorder's yard: every element it
 * draws, in the words of the How it works legend (ELEMENT_TEXT, written
 * once), and the way to that legend, where each one is shown on a yard.
 * Loaded on demand, so the recorder's first load does not carry the words.
 */
export function YardKey() {
  const { nav } = useServices();
  return (
    <div className="space-y-3">
      <dl className="space-y-2 text-sm" data-testid="yard-key-list">
        {YARD_ELEMENTS.map((e) => (
          <div key={e}>
            <dt className="font-semibold">{ELEMENT_TEXT[e].name}</dt>
            <dd className="text-muted">{ELEMENT_TEXT[e].text}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm">
        <TextButton
          variant="link"
          onClick={() => {
            nav.go({ view: "how" });
          }}
        >
          Point at each one on a yard in How it works
        </TextButton>
      </p>
    </div>
  );
}
