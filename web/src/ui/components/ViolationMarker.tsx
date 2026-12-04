import { Tooltip } from "./Tooltip.tsx";

export interface ViolationMarkerProps {
  /** Horizontal position inside a relatively positioned track, as a CSS length. */
  readonly left: string;
  /** Accessible name and tooltip. */
  readonly label: string;
  readonly onClick: () => void;
}

/** A violation diamond on a track, such as the scrubber; pressing it jumps there. */
export function ViolationMarker({ left, label, onClick }: ViolationMarkerProps) {
  return (
    <span className="absolute top-0" style={{ left }}>
      <Tooltip content={label} describe={false} placement="bottom">
        <button type="button" className="ui-marker" aria-label={label} onClick={onClick} />
      </Tooltip>
    </span>
  );
}
