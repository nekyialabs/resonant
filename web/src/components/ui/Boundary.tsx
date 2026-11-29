import { Component, type ErrorInfo, type ReactNode } from "react";
import { Copy, RotateCcw, TriangleAlert } from "lucide-react";
import { reportError } from "../../errors";

// A crash guard: if anything inside throws while drawing, this part shows what went wrong
// and a way to draw it again, and the rest of Resonant keeps working. The error goes to the
// server's log (Settings › Diagnostics).

interface Props {
  /** What this part is, as people would say it: "the conversation", "the Files tab". */
  where: string;
  children: ReactNode;
  /** When this changes (another session, another tab), the part gets a fresh start. */
  resetKey?: unknown;
  /** Small, for a strip or a pane. */
  compact?: boolean;
  /** The whole app: the way back is reloading the page. */
  page?: boolean;
}

interface State {
  error: Error | null;
  /** Bumped by "Reload this part", so everything inside starts again from scratch. */
  round: number;
  copied: boolean;
}

export class Boundary extends Component<Props, State> {
  state: State = { error: null, round: 0, copied: false };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    reportError(this.props.where, error, info.componentStack ?? undefined);
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null, copied: false });
  }

  private retry = () => {
    if (this.props.page) {
      location.reload();
      return;
    }
    this.setState((s) => ({ error: null, round: s.round + 1, copied: false }));
  };

  private copy = () => {
    const e = this.state.error;
    if (!e) return;
    const text = `Resonant: ${this.props.where} stopped working\n${e.message}\n\n${e.stack ?? ""}\n\nPage: ${location.href}\n${navigator.userAgent}`;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => this.setState({ copied: true }))
      .catch(() => {});
  };

  render() {
    const { error, round, copied } = this.state;
    if (!error) return <Part key={round}>{this.props.children}</Part>;
    const { where, compact, page } = this.props;
    return (
      <div className={`boundary ${compact ? "compact" : ""} ${page ? "page" : ""}`} role="alert">
        <span className="boundary-tile" aria-hidden="true">
          <TriangleAlert size={compact ? 14 : 18} strokeWidth={1.75} />
        </span>
        <div className="boundary-body">
          <p className="boundary-title">{cap(where)} stopped working</p>
          {!compact && (
            <p className="boundary-text">
              {page
                ? "Something on the page went wrong. Reloading it usually fixes this."
                : "The rest of Resonant is fine. Drawing this part again usually fixes it."}
            </p>
          )}
          <code className="boundary-error">{plain(error.message)}</code>
          <div className="boundary-acts">
            <button type="button" className="btn sm primary" onClick={this.retry}>
              <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
              {page ? "Reload the page" : "Reload this part"}
            </button>
            {!compact && (
              <button type="button" className="btn sm" onClick={this.copy}>
                <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
                {copied ? "Copied" : "Copy details"}
              </button>
            )}
          </div>
          {!compact && <p className="boundary-hint">It's in the log in Settings › Diagnostics too.</p>}
        </div>
      </div>
    );
  }
}

/** A keyed wrapper, so "Reload this part" mounts everything inside afresh. */
function Part({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/** React's production errors are a link; say the common ones in words (Copy details has it all). */
function plain(message: string): string {
  const m = /Minified React error #(\d+)/.exec(message);
  if (!m) return message || "Unknown error";
  const said: Record<string, string> = {
    "31": "Something in it isn't text Resonant can draw",
    "185": "It kept redrawing itself without end",
    "418": "What the server sent didn't match the page",
  };
  return `${said[m[1]] ?? "React couldn't draw it"} (React error ${m[1]}).`;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
