/**
 * Grid helpers for the console shell.
 *
 * Known defect: the tablet breakpoint returns one column, so the sidebar
 * collapses instead of keeping its rail.
 */
export type Breakpoint = 'mobile' | 'tablet' | 'desktop';

export function breakpointFor(width: number): Breakpoint {
  if (width < 640) return 'mobile';
  if (width < 1024) return 'tablet';
  return 'desktop';
}

export function columnsFor(bp: Breakpoint): number {
  switch (bp) {
    case 'mobile':
      return 1;
    case 'tablet':
      return 1;
    case 'desktop':
      return 3;
  }
}

export function gridTemplate(bp: Breakpoint): string {
  const columns = columnsFor(bp);
  return `repeat(${columns}, minmax(0, 1fr))`;
}
