/* eslint-disable @next/next/no-html-link-for-pages -- Native navigation keeps the menu usable before hydration. */
const groups = [
  {
    label: "Play",
    links: [
      { href: "/", label: "The Decision" },
      { href: "/overview", label: "Overview" },
    ],
  },
  {
    label: "Live",
    links: [
      { href: "/livemode", label: "Match centre" },
      { href: "/live", label: "Replay & video" },
    ],
  },
  { label: "Match report", links: [{ href: "/watch", label: "From GPS watches" }] },
  {
    label: "Scout",
    links: [
      { href: "/gameplan", label: "Opponent analysis" },
      { href: "/teams", label: "Teams" },
      { href: "/matchups", label: "Matchups" },
      { href: "/styles", label: "Tactical styles" },
      { href: "/playbooks", label: "Playbooks" },
    ],
  },
  { label: "Research", links: [{ href: "/lab", label: "Model lab" }] },
];

export function Nav() {
  return (
    <header className="gp-nav">
      <div className="gp-nav-inner">
        <a href="/" className="gp-brand" aria-label="GamePlan home">
          <Logo />
          <span>GAME<span>PLAN</span></span>
        </a>
        <nav className="gp-nav-links" aria-label="Primary navigation">
          {groups.map((group) => (
            <div className="gp-nav-group" key={group.label}>
              <a href={group.links[0].href} data-section={group.label}>{group.label}</a>
              {group.links.length > 1 && (
                <details name="gameplan-desktop-menu">
                  <summary aria-label={group.label + " menu"}><span className="gp-chevron" aria-hidden="true" /></summary>
                  <div className="gp-dropdown">
                    {group.links.map(({href, label}) => <a key={href} href={href}>{label}</a>)}
                  </div>
                </details>
              )}
            </div>
          ))}
        </nav>
        <details className="gp-mobile-menu">
          <summary>Menu</summary>
          <nav className="gp-mobile-links" aria-label="Primary navigation">
            {groups.map((group) => <div key={group.label}>
              <strong>{group.label}</strong>
              {group.links.map(({href, label}) => <a key={href} href={href}>{label}</a>)}
            </div>)}
          </nav>
        </details>
      </div>
    </header>
  );
}
export function Logo() {
  return (
    <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
      <rect
        x="2"
        y="5"
        width="28"
        height="22"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path
        d="M16 5V27M2 11H8V21H2M30 11H24V21H30"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <circle
        cx="16"
        cy="16"
        r="4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path d="M6 25 24 7" stroke="#d3fa52" strokeWidth="2.5" />
    </svg>
  );
}
