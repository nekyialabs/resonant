export function MenuButton({ onClick, floating }: { onClick: () => void; floating?: boolean }) {
  return (
    <button
      className="btn icon menu-btn"
      aria-label="Sessions"
      onClick={onClick}
      style={floating ? { position: "absolute", top: 12, left: 12, zIndex: 5 } : undefined}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
        <path d="M4 7h16M4 12h16M4 17h10" />
      </svg>
    </button>
  );
}
