export type Trait = { label: string; dir: "high" | "low"; z: number };

export type Style = {
  id: number;
  name: string;
  color: string;
  count: number;
  share: number;
  ppg: number;
  adj_pts: number;
  xgd: number;
  traits: Trait[];
  z: number[];
  raw: Record<string, number>;
  exemplars: { id: number; name: string; n: number }[];
};

export type Cell =
  | { n: 0 }
  | {
      n: number;
      win: number;
      draw: number;
      loss: number;
      ppg: number;
      xgd: number;
      adj_xgd: number;
      adj_pts: number;
      se_pts: number;
    };

export type TeamSummary = {
  id: number;
  name: string;
  comp: string;
  matches: number;
  w: number;
  d: number;
  l: number;
  ppg: number;
  gf: number;
  ga: number;
  xg: number;
  xga: number;
  elo: number;
  style_dist: number[];
  primary_style: number;
  pca: [number, number];
  radar: number[];
  twins: { id: number; name: string; sim: number }[];
  formation: string | null;
};

export type Pattern = {
  id: number;
  name: string;
  count: number;
  xg_per_shot: number;
  goal_rate: number;
  median_actions: number;
  path: [number, number][];
  example: [number, number][];
  play_patterns: Record<string, number>;
};

export type VsStyle = { n: 0 } | { n: number; ppg: number; adj_pts: number; xgd: number };

export type Summary = {
  meta: {
    matches: number;
    team_matches: number;
    teams: number;
    competitions: string[];
    season: string;
    chains: number;
    source: string;
  };
  features: { key: string; label: string }[];
  radar_axes: string[];
  styles: Style[];
  silhouette: Record<string, number>;
  matrix: Cell[][];
  counters: { vs: number; ranking: ({ style: number } & Extract<Cell, { win: number }>)[] }[];
  slayers: {
    vs: number;
    best: ({ team: number; name: string } & Extract<VsStyle, { ppg: number }>)[];
    worst: ({ team: number; name: string } & Extract<VsStyle, { ppg: number }>)[];
  }[];
  formations: { list: string[]; matrix: Record<string, Record<string, { n: number; ppg: number; adj_pts: number }>> };
  teams: TeamSummary[];
  pca: { explained: number[]; loadings: { feature: string; w: number }[][] };
  patterns: Pattern[];
  style_model: { features: string[]; log1p: string[]; per90: string[]; mean: number[]; scale: number[]; centroids: number[][] };
  model: {
    classes: string[];
    n_styles: number;
    coef: number[][];
    intercept: number[];
    C: number;
    cv: { logloss: number; accuracy: number };
    elo_only_cv: { logloss: number; accuracy: number };
    base_rate: number[];
    prematch: Record<string, { logloss: number; accuracy: number }>;
    prematch_n_test: number;
  };
};

export type TeamDetail = TeamSummary & {
  features: Record<string, number>;
  style_z: number[];
  vs_style: VsStyle[];
  heat: { touch: number[]; defend: number[]; press: number[] };
  network: { nodes: { pos: string; x: number; y: number; n: number }[]; edges: { a: string; b: string; n: number }[] };
  shots: [number, number, number, number, string][];
  timeline: {
    match_id: number;
    date: string;
    opp: string;
    opp_id: number;
    home: number;
    gf: number;
    ga: number;
    style: number;
    opp_style: number;
    xg: number;
    xga: number;
    formation: string | null;
    possession: number;
  }[];
  playbook: { pattern: number; count: number; share: number; lift: number; xg: number }[];
  weakness: { pattern: number; conceded: number; xg_pm: number; vs_league: number }[];
  formations: Record<string, number>;
  players: Player[];
  xi: { formation: string; matches: number; slots: { pos: string; id: number; starts: number }[] } | null;
};

export type Player = {
  id: number;
  name: string;
  pos: string | null;
  group: "GK" | "CB" | "FB" | "MID" | "ATT" | "FWD";
  min: number;
  apps: number;
  starts: number;
  goals: number;
  assists: number;
  xg: number;
  key_passes: number;
  dribbles: number;
  tackles_int: number;
  pressures: number;
  pass_pct: number | null;
  attrs: Record<string, number>;
  ovr: number;
};
