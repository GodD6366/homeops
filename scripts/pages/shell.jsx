import { useSyncExternalStore } from 'react';

function subscribe(callback) {
  window.addEventListener('demo-query', callback);
  return () => window.removeEventListener('demo-query', callback);
}

export function useSearchParams() {
  return new URLSearchParams(useSyncExternalStore(subscribe, () => location.search));
}

export default function Shell({ children, tabs }) {
  return (
    <>
      {tabs && (
        <div className="tabs">
          {tabs.map((tab) => (
            <button
              key={tab.label}
              aria-pressed={!!tab.active}
              onClick={tab.onClick ?? (() => window.parent.openDemo('/scene'))}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}
      {children}
    </>
  );
}

// Editor only navigates back to the plan. The host owns hash routing.
export function useRouter() {
  return { replace: () => window.parent.openDemo('/scene', true) };
}
