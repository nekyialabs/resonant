import { useEffect, useState } from "react";
import { Socket, type SessionSummary } from "../api";
import { attachOutbox } from "../outbox";
import { writeHash } from "../machines";
import { SessionView } from "../SessionView";
import { KeepView } from "./Keep";
import { MenuButton } from "./MenuButton";
import { AgentNameContext, DEFAULT_AGENT } from "../agent";
import "../home.css";

// The Offline screen's reading view: one conversation, or today's Keep, from this device's copy.
// They are the usual pages: each reads its copy when the machine doesn't answer and says when
// it's from. A message or a tap made here waits in the outbox; the menu button goes back.

export type Reading =
  | { kind: "session"; machine: string; sessionId: string; title: string; cwd: string | null; at: number; agent?: string }
  | { kind: "keep"; machine: string; at: number };

export function OfflineReader({ reading, onBack }: { reading: Reading; onBack: () => void }) {
  const [socket] = useState(() => new Socket(reading.machine));
  const [connected, setConnected] = useState(false);
  // When Resonant answers again, the app opens where you were reading.
  useEffect(() => {
    if (reading.kind === "session") writeHash(reading.machine, reading.sessionId);
  }, [reading]);
  useEffect(() => {
    const detach = attachOutbox(socket);
    const off = socket.onState(setConnected);
    socket.connect();
    return () => {
      off();
      detach();
      socket.close();
    };
  }, [socket]);

  if (reading.kind === "keep") {
    return (
      <div className="shell offline-shell">
        <main className="convo home-page">
          <header className="topbar">
            <MenuButton onClick={onBack} />
            <div className="crumb">
              <h1 className="offline-crumb">Keep</h1>
            </div>
          </header>
          <div className="scroll">
            <div className="column hm kp-col">
              <KeepView machine={reading.machine} socket={socket} machineName="this machine" onSettings={onBack} />
            </div>
          </div>
        </main>
      </div>
    );
  }
  const summary: SessionSummary = {
    sessionId: reading.sessionId,
    title: reading.title,
    cwd: reading.cwd,
    gitBranch: null,
    lastModified: reading.at,
    createdAt: null,
    live: false,
    status: null,
    maybeOpenElsewhere: false,
    archived: false,
    pinnedAt: null,
  };
  return (
    <div className="shell offline-shell">
      <AgentNameContext.Provider value={reading.agent || DEFAULT_AGENT}>
        <SessionView
          sessionId={reading.sessionId}
          summary={summary}
          socket={socket}
          connected={connected}
          onForked={() => {}}
          panel={null}
          onPanel={() => {}}
          onMenu={onBack}
          onOpenUsage={() => {}}
        />
      </AgentNameContext.Provider>
    </div>
  );
}
