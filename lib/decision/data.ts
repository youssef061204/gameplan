import type { GameFrame, MatchInfo, RawFrame } from "../touchline/schema";
import type { PassModelJSON, XT } from "../touchline/models";
export type DecisionData = {
  info: MatchInfo;
  frames: RawFrame[];
  frame: GameFrame;
  direction: number;
  model: PassModelJSON;
  xt: XT;
};
