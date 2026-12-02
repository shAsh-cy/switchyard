import { SwitchState } from "../../gen/constants.ts";

/**
 * Layout of the switch state machine drawn in the inspector. The edges are
 * the transitions listed in docs/PROTOCOL.md section 4; this is a picture of
 * that table, and the UI never uses it to decide anything.
 */
export const diagramNodes: readonly { state: number; col: number; row: number }[] = [
  { state: SwitchState.SwitchInitiated, col: 0, row: 1 },
  { state: SwitchState.SwitchDebitReserved, col: 1, row: 1 },
  { state: SwitchState.SwitchCreditUncertain, col: 2, row: 1 },
  { state: SwitchState.SwitchCreditPosted, col: 2, row: 0 },
  { state: SwitchState.SwitchCompleted, col: 3, row: 0 },
  { state: SwitchState.SwitchFailed, col: 0, row: 2 },
  { state: SwitchState.SwitchReversalPending, col: 1, row: 2 },
  { state: SwitchState.SwitchReversed, col: 2, row: 2 },
];

export const diagramEdges: readonly { from: number; to: number; label: string }[] = [
  { from: SwitchState.SwitchInitiated, to: SwitchState.SwitchDebitReserved, label: "RESERVED" },
  { from: SwitchState.SwitchInitiated, to: SwitchState.SwitchFailed, label: "DECLINED" },
  { from: SwitchState.SwitchInitiated, to: SwitchState.SwitchReversalPending, label: "reserve deadline" },
  { from: SwitchState.SwitchDebitReserved, to: SwitchState.SwitchCreditPosted, label: "CREDITED" },
  { from: SwitchState.SwitchDebitReserved, to: SwitchState.SwitchReversalPending, label: "DECLINED" },
  { from: SwitchState.SwitchDebitReserved, to: SwitchState.SwitchCreditUncertain, label: "credit deadline" },
  { from: SwitchState.SwitchCreditUncertain, to: SwitchState.SwitchCreditPosted, label: "ALREADY_CREDITED or CREDITED" },
  { from: SwitchState.SwitchCreditUncertain, to: SwitchState.SwitchReversalPending, label: "CANCELLED or DECLINED" },
  { from: SwitchState.SwitchCreditPosted, to: SwitchState.SwitchCompleted, label: "COMMITTED" },
  { from: SwitchState.SwitchReversalPending, to: SwitchState.SwitchReversed, label: "VOIDED" },
];
