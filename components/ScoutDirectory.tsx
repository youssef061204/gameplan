"use client";

import Link from "next/link";
import { useState } from "react";
import { StyleBar } from "@/components/ui";

type Team = { id: number; name: string; comp: string; ppg: number; style_dist: number[] };
const normalize = (value: string) => value.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").trim();

export function ScoutDirectory({ teams, styles }: { teams: Team[]; styles: { color: string; name: string }[] }) {
  const [query, setQuery] = useState("");
  const [league, setLeague] = useState("");
  const leagues = [...new Set(teams.map((team) => team.comp))].sort();
  const matches = teams.filter((team) => (!league || league === team.comp) && normalize(team.name).includes(normalize(query)));
  return <section className="scout-directory" aria-labelledby="scout-directory-title">
    <div className="scout-directory__heading">
      <div><h2 id="scout-directory-title">Team dossiers</h2><p>2015/16 league season</p></div>
      <div className="scout-directory__filters">
        <label>Team<input type="search" placeholder="Search teams" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <label>Competition<select value={league} onChange={(event) => setLeague(event.target.value)}><option value="">All competitions</option>{leagues.map((name) => <option key={name}>{name}</option>)}</select></label>
      </div>
    </div>
    <p className="scout-count" role="status">{matches.length} {matches.length === 1 ? "team" : "teams"}</p>
    {matches.length === 0 ? <p className="scout-empty">No teams match these filters. <button type="button" onClick={() => { setQuery(""); setLeague(""); }}>Clear filters</button></p> :
      <div className="scout-directory__list">
        {leagues.filter((name) => matches.some((team) => team.comp === name)).map((name) => <section key={name}>
          <h3>{name}</h3>
          <ul>
            {matches.filter((team) => team.comp === name).sort((a,b) => b.ppg - a.ppg).map((team) => <li key={team.id}>
              <Link href={`/teams/${team.id}`} prefetch={false}>
                <span>{team.name}</span><span className="scout-ppg">{team.ppg.toFixed(2)} ppg</span>
                <span className="scout-style" aria-hidden="true"><StyleBar dist={team.style_dist} styles={styles} height={5} /></span><span aria-hidden="true">↗</span>
              </Link>
            </li>)}
          </ul>
        </section>)}
      </div>
    }
  </section>;
}
