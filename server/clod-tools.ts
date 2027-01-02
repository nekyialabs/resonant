import { ARTIFACT_TOOL, BACKGROUND_TOOL, CONTEXT_TOOL, PREVIEW_TOOL, REACT_TOOL, SEND_FILE_TOOL, SPACE_TOOL, VOICE_NOTE_TOOL } from "./artifacts.js";
import { GIF_TOOL } from "./gif-ref.js";
import { HOME_TOOLS } from "./home-tools.js";
import { KEEP_TOOLS } from "./keep-tools.js";
import { ROUTINE_TOOLS } from "./routine-tools.js";

/**
 * Every tool Resonant gives a session, allowed without asking. Each needs a line in
 * agent-guide.ts (test/agent-guide.test.ts checks), so the agent knows when to use it.
 */
export const RESONANT_TOOLS = [ARTIFACT_TOOL, PREVIEW_TOOL, REACT_TOOL, SEND_FILE_TOOL, VOICE_NOTE_TOOL, SPACE_TOOL, CONTEXT_TOOL, BACKGROUND_TOOL, GIF_TOOL, ...ROUTINE_TOOLS, ...HOME_TOOLS, ...KEEP_TOOLS];
