import type { ReactNode } from "react";

function icon(paths: ReactNode) {
  return function Icon() {
    return (
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {paths}
      </svg>
    );
  };
}

export const CollectionsIcon = icon(<path d="M3.5 7.5v10a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-6.5l-2-3H5.5a2 2 0 0 0-2 2z" />);
export const EnvironmentsIcon = icon(<path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8zM3.5 12l8.5 4.5 8.5-4.5M3.5 16l8.5 4.5 8.5-4.5" />);
export const HistoryIcon = icon(<path d="M4 12a8 8 0 1 0 2.5-5.8M4 4.5v4h4M12 8v4.5l3 2" />);
export const TeamsIcon = icon(<path d="M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 19.5a6.5 6.5 0 0 1 13 0M16 5a3.5 3.5 0 0 1 0 6.5M18.5 14.5a6.5 6.5 0 0 1 3 5" />);
export const MarketplaceIcon = icon(<path d="M4 9.5V19a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9.5M3 9.5L5 4h14l2 5.5a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0zM10 20v-5h4v5" />);
export const ActivityIcon = icon(<path d="M3.5 12h4l2.5-6.5 4 13 2.5-6.5h4" />);
export const CloseIcon = icon(<path d="M7 7l10 10M17 7L7 17" />);
export const PlusIcon = icon(<path d="M12 5.5v13M5.5 12h13" />);

export function Logo({ size }: { size: number }) {
  return <img src="/favicon.svg" width={size} height={size} alt="" />;
}
