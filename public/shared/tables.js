// League tables: the leagues offered, and how a table is split into pages. Shared by the server, overlay and dock.

export const TABLE_LEAGUES = [
  { id: 'premier-league', name: 'Premier League' },
  { id: 'scottish-premiership', name: 'Scottish Premiership' },
  { id: 'scottish-championship', name: 'Scottish Championship' },
  { id: 'scottish-league-one', name: 'Scottish League One' },
  { id: 'scottish-league-two', name: 'Scottish League Two' },
];

/** A table this long or shorter fits on one page; a longer one (the Premier League) scrolls down 10 at a time. */
export const ONE_PAGE_MAX = 12;
export const ROWS_PER_PAGE = 10;

/**
 * The pages to show for the ticked leagues, in the order of TABLE_LEAGUES.
 * Each page: { id, name, rows (the whole table or group), start (first row shown), shown (rows on screen), part }.
 * A league split into groups (the Premiership after the split) gets a page per group.
 */
export function tablePages(leagues, ticked) {
  const pages = [];
  for (const { id } of TABLE_LEAGUES) {
    if (!ticked.includes(id)) continue;
    const lg = leagues?.[id];
    if (!lg?.groups?.length) continue;
    for (const g of lg.groups) {
      const name = lg.groups.length > 1 && g.name ? `${lg.name} · ${g.name}` : lg.name;
      if (g.rows.length <= ONE_PAGE_MAX) { pages.push({ id, name, rows: g.rows, start: 0, shown: g.rows.length, part: '' }); continue; }
      const n = Math.ceil(g.rows.length / ROWS_PER_PAGE);
      for (let i = 0; i < n; i++) {
        pages.push({ id, name, rows: g.rows, start: i * ROWS_PER_PAGE, shown: ROWS_PER_PAGE, part: `${i + 1}/${n}` });
      }
    }
  }
  return pages;
}

/** The leagues to show: the ones ticked, or (none ticked) the match's own league if it's one of these. */
export function tickedLeagues(table, competition = '') {
  if (table?.leagues?.length) return table.leagues;
  const c = String(competition).toLowerCase().trim();
  const own = TABLE_LEAGUES.find(l => l.name.toLowerCase() === c || l.name.toLowerCase().replace(/^scottish /, '') === c);
  return own ? [own.id] : [];
}

const norm = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/\b(fc|afc|the)\b/g, '').replace(/[^a-z0-9]/g, '');

/** Is this table row one of the teams in our match? Matched on the team's name (or short name). */
export function rowIsTeam(row, team) {
  if (!team) return false;
  const names = [team.name, team.short].map(norm).filter(n => n.length >= 3);
  const rowNames = [row.name, row.short].map(norm).filter(Boolean);
  return names.some(n => rowNames.includes(n));
}
