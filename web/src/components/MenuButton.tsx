import { Menu } from "lucide-react";

export function MenuButton({ onClick, floating }: { onClick: () => void; floating?: boolean }) {
  return (
    <button className={`btn icon sm muted menu-btn ${floating ? "floating" : ""}`} aria-label="Sessions" onClick={onClick}>
      <Menu size={18} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}
