import { createSdkMcpServer, tool } from "./sdk.js";
import { z } from "zod";
import { runPreviewCheck } from "./preview-check.js";
import { serverInstructions } from "./agent-guide.js";
import { MAX_SENT_BYTES, SendError, formatBytes, sendFile, sentResultText } from "./sent-files.js";
import { BackdropError, STRENGTHS, backdrops, parsePosition } from "./backdrops.js";
import { MAX_SPOKEN_CHARS, speech } from "./speak.js";
import type { Gif } from "./gif-ref.js";
import { gifTool } from "./gif-tool.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";

// The artifact tool Resonant gives every session it runs. Claude calls it to put something in
// front of the person: "show" draws it inline in the conversation once (a chart, a
// diagram, a mockup); "keep" adds a card that opens in the side panel and gets a new
// version each time Claude calls again with the same id (a plan, a doc, a page).
//
// Nothing is stored here: the tool call itself, saved in the session's transcript, is the
// artifact. The page reads every call back from the transcript, so artifacts belong to
// their session and survive restarts, forks and reloads.

export const ARTIFACT_SERVER = "resonant";
/** Before v4 this server was called "clod": old transcripts name its tools mcp__clod__…. */
export const ownToolName = (name: string): string => name.replace(/^mcp__clod__/, "mcp__resonant__");
export const ARTIFACT_TOOL = `mcp__${ARTIFACT_SERVER}__artifact`;
export const PREVIEW_TOOL = `mcp__${ARTIFACT_SERVER}__preview`;
export const REACT_TOOL = `mcp__${ARTIFACT_SERVER}__react`;
export const SEND_FILE_TOOL = `mcp__${ARTIFACT_SERVER}__send_file`;
export const VOICE_NOTE_TOOL = `mcp__${ARTIFACT_SERVER}__voice_note`;
export const SPACE_TOOL = `mcp__${ARTIFACT_SERVER}__space`;
export const CONTEXT_TOOL = `mcp__${ARTIFACT_SERVER}__context`;
export const BACKGROUND_TOOL = `mcp__${ARTIFACT_SERVER}__background`;

const BACKGROUND_DESCRIPTION = `Set a picture as the background of this conversation in Resonant, or take it away. It fills the space behind the chat, on every page open on this session (their phone too), softened so the words stay easy to read in light and dark mode. Only this session gets it.

Use it when the person asks for a background, or when a picture would make this conversation feel like a place: somewhere you're talking from, a season, a mood you share. The person can change it, make it fainter or clearer, or remove it from the session details, so don't keep swapping it on your own.

picture: a picture file on this computer (PNG, JPEG, WebP, GIF or AVIF), absolute or relative to this session's folder. Resonant keeps its own copy.
strength: how much of the picture shows: "faint", "soft" (the default) or "clear". Give it alone to change just that.
position: which part of the picture stays in view when it's cropped to fill the space (a wide screen and a phone crop it differently): "top", "bottom", "left", "right", "center", two of them like "top left", or percent across and down like "30% 70%". A new picture starts centred. Give it alone to move the current one.
remove: true takes the background away.`;

const CONTEXT_DESCRIPTION = `How full your context window is right now, measured by Claude Code the way /context does: tokens used out of the window, where Claude Code compacts on its own and how much room is left before it does, and what's taking the room (system prompt, tools, MCP tools by server, memory files, skills, and your messages split into the person's, your replies, tool calls and tool results, with the heaviest tools). The person sees the same numbers in Resonant's context gauge.

Call it before a big job (reading many files, a long run of tool calls), when a note says the window is past half, or whenever you want to know how much room you have.`;

const SEND_FILE_DESCRIPTION = `Send the person a real file from this computer, as an attachment in the conversation: a PDF, a picture, a song or voice memo, a video, a zip, a Word document, a spreadsheet, anything. They see a card they can open or download, on their phone too. Pictures show inline and open full screen (they can save them to their photos), audio and video play in place, PDFs open.

Use it whenever the person should get the file itself, not a description of it: something you made, exported, rendered, downloaded or found for them. To show something you write yourself (a page, a chart, a document), the artifact tool is usually better.

To send several pictures together, call it once per picture, one right after another: they show as one grid.

path: the file, absolute or relative to this session's folder. A folder can't be sent: zip it first. At most ${formatBytes(MAX_SENT_BYTES)}. Resonant keeps its own copy, so later changes to the file don't change what they got.
name: what to call it, if not its own file name.
note: one line shown with it, in your voice, if it needs one.`;

const VOICE_NOTE_DESCRIPTION = `Send the person a voice note in your own voice: the words you give, spoken by the voice they chose for you in Settings › Hearing › Speaking (their own voice server, ElevenLabs or OpenRouter), as a short recording in the conversation. They play it in place, on their phone too, and can download it.

Use it when a spoken note fits better than text: a goodnight, a hello when they wake, something tender or playful, or when they ask to hear you. Write the words the way you'd say them out loud: no markdown, lists, links or code. Keep it under a minute or two; longer notes take a while to make. If speaking is off or not set up, it says so: tell them in words instead.

text: what you say, at most ${MAX_SPOKEN_CHARS} characters.
note: one line shown with it, if it needs one.

If no voice server with a voice is connected, it says so and nothing is sent.`;

const SPACE_DESCRIPTION = `Look around: what's here right now, worked out as you ask. Your HUD in full and which of its lines are on, this machine and the others Resonant can reach (and whether they're up), this session (folder, mode, model), every MCP server with its state and tool count, your skills and commands and the plugins and mods that added theirs, Home, Keep and routines at a glance, and where Resonant and its files are. Call it when you're not sure what you have, or before telling the person something can't be done here. They see only that you looked around, among your steps.`;

const REACT_DESCRIPTION = `React to one of the person's messages with an emoji, as in a chat app. They see it on their message in Resonant. The person can react to your replies too; you hear about those in a note with their next message.

message picks which of their messages: leave it out for their latest one, "last-2" for the one before, a message id from a note, or a few words quoted from the message (a voice message counts, by its words). remove: true takes your reaction back.`;

export interface ReactArgs {
  emoji: string;
  message?: string;
  remove?: boolean;
}

const DESCRIPTION = `Show the person something in Resonant, the web page they're using to talk to you.

mode "show": draws it once, inline in the conversation, above your reply. For things looked at once: a chart, a diagram, a table of numbers, a quick mockup.
mode "keep": adds a card to the conversation that opens beside the chat, with versions. For things the person comes back to: a plan, a document, a page, a component. To make a new version, call again with the same id and the whole new content.

type "html": a fragment or a full page. It runs in a sandbox with scripts allowed but no network access except https scripts, styles, images and fonts. Lay it out for a column about 720px wide: no page background (it sits on the conversation), no outer card or title banner, 16px padding on inner boxes, var(--radius) corners, fixed pixel heights for charts, never vh units. Resonant's theme is set as CSS variables on :root, and follows light and dark mode: --bg, --bg-2, --bg-3, --surface, --text, --text-2, --text-3, --line, --line-2, --amber (Claude's accent), --lavender (the person's), --add, --del, --chart-1 to --chart-6, --radius, --font-serif, --font-sans, --font-mono. Use them instead of your own colours.
type "svg": one <svg> element; the same variables apply.
type "markdown": rendered in Resonant's own typography.
type "code": shown as source; set language.

The person sees errors your page throws, so check it works: the preview tool renders it (html plus artifact: true) and shows you a screenshot and its errors.`;

const PREVIEW_DESCRIPTION = `Look at a web page the way the person would: Resonant renders it in a headless browser on this computer and gives you a screenshot plus its console errors, warnings, uncaught exceptions and failed requests. Use it to check your work after changing a page, instead of guessing.

Give exactly one of:
- url: a dev server on this computer, like "localhost:5173" or "http://localhost:3000/settings". Start the server first (in the background).
- file: an HTML file in this session's folder, like "site/index.html". Its CSS, scripts and images load from the folder.
- html: an HTML document or fragment. With artifact: true it gets Resonant's artifact theme and fonts, so you can check an artifact before showing it.

device "phone" checks a 390px-wide phone view. full_page captures the whole page, not just the first screen. selector screenshots one element. color_scheme sets prefers-color-scheme (default dark, like Resonant). wait_ms waits longer for slow pages.

The person sees each check, with its screenshot, in the conversation.`;

export function artifactServer(
  ctx: {
    cwd: string | null;
    react?: (args: ReactArgs) => Promise<string>;
    sessionId?: () => string | null;
    sentRoot?: string;
    /** Words to audio for voice_note; the voice server's voice by default (tests pass their own). */
    speak?: (text: string) => Promise<Buffer>;
    /** The space tool's answer, from the running session. */
    space?: () => Promise<string>;
    /** The context tool's answer, from the running session. */
    context?: () => Promise<string>;
    /** The gif tool's search, done by an open page (gif-search.ts). */
    gifs?: (q: string) => Promise<Gif[]>;
  } = { cwd: null },
) {
  return createSdkMcpServer({
    name: ARTIFACT_SERVER,
    version: "1.0.0",
    alwaysLoad: true,
    instructions: serverInstructions("resonant"),
    tools: [
      tool(
        "artifact",
        DESCRIPTION,
        {
          id: z
            .string()
            .min(1)
            .max(80)
            .regex(/^[a-z0-9][a-z0-9-]*$/, "lower-case letters, digits and dashes")
            .describe('A short stable name, like "share-link-flow". Reuse it to publish a new version of a kept artifact.'),
          title: z.string().min(1).max(120).describe("What the person sees as its name."),
          mode: z.enum(["show", "keep"]),
          type: z.enum(["html", "svg", "markdown", "code"]),
          content: z.string().min(1).max(500_000).describe("The whole artifact, not a diff."),
          language: z.string().max(40).optional().describe('For type "code": the language, like "ts".'),
        },
        async (args) => ({
          content: [
            {
              type: "text",
              text:
                args.mode === "keep"
                  ? `Saved "${args.title}" (id ${args.id}). The person sees a card in the conversation that opens it beside the chat. Call again with id "${args.id}" to make a new version.`
                  : `Shown "${args.title}" in the conversation.`,
            },
          ],
        }),
      ),
      tool(
        "preview",
        PREVIEW_DESCRIPTION,
        {
          url: z.string().max(2000).optional().describe('A dev server on this computer, like "localhost:5173/about".'),
          file: z.string().max(1000).optional().describe("An HTML file in this session's folder, relative to it."),
          html: z.string().max(500_000).optional().describe("An HTML document or fragment to render."),
          artifact: z.boolean().optional().describe("With html: frame it like Resonant's artifact tool does (theme variables, fonts, background)."),
          device: z.enum(["desktop", "phone"]).optional().describe("desktop is 1280×800 (default), phone is 390×844."),
          width: z.number().int().min(240).max(2560).optional(),
          height: z.number().int().min(240).max(4000).optional(),
          full_page: z.boolean().optional(),
          selector: z.string().max(300).optional().describe("A CSS selector: screenshot only the first match."),
          color_scheme: z.enum(["dark", "light"]).optional(),
          wait_ms: z.number().int().min(0).max(15000).optional().describe("Extra time to wait after the page loads."),
        },
        async (args) => {
          try {
            const r = await runPreviewCheck(args, { cwd: ctx.cwd });
            const content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] = [{ type: "text", text: r.text }];
            if (r.image) content.push({ type: "image", data: r.image.data, mimeType: r.image.mimeType });
            return { content, isError: r.isError };
          } catch (err) {
            return { content: [{ type: "text", text: (err as Error).message || String(err) }], isError: true };
          }
        },
      ),
      tool(
        "send_file",
        SEND_FILE_DESCRIPTION,
        {
          path: z.string().min(1).max(2000).describe("The file on this computer, absolute or relative to this session's folder."),
          name: z.string().max(160).optional().describe("What the person sees it called, if not its own name."),
          note: z.string().max(300).optional().describe("One line shown with the file."),
        },
        async (args) => {
          try {
            const f = await sendFile({ path: args.path, name: args.name, cwd: ctx.cwd, sessionId: ctx.sessionId?.() ?? null }, ctx.sentRoot);
            return { content: [{ type: "text", text: sentResultText(f) }] };
          } catch (err) {
            const text = err instanceof SendError ? err.message : `Couldn't send it: ${(err as Error).message || String(err)}`;
            return { content: [{ type: "text", text }], isError: true };
          }
        },
      ),
      tool(
        "voice_note",
        VOICE_NOTE_DESCRIPTION,
        {
          text: z.string().min(1).max(MAX_SPOKEN_CHARS).describe("What you say, written the way you'd say it."),
          note: z.string().max(300).optional().describe("One line shown with the voice note."),
        },
        async (args) => {
          const tmp = path.join(os.tmpdir(), `resonant-voice-note-${randomBytes(6).toString("hex")}.mp3`);
          try {
            await fs.promises.writeFile(tmp, await (ctx.speak ?? speech)(args.text));
            const f = await sendFile({ path: tmp, name: "voice-note.mp3", cwd: ctx.cwd, sessionId: ctx.sessionId?.() ?? null }, ctx.sentRoot);
            return { content: [{ type: "text", text: sentResultText(f) }] };
          } catch (err) {
            return { content: [{ type: "text", text: `Couldn't send the voice note: ${(err as Error).message || String(err)}` }], isError: true };
          } finally {
            void fs.promises.rm(tmp, { force: true }).catch(() => {});
          }
        },
      ),
      tool(
        "react",
        REACT_DESCRIPTION,
        {
          emoji: z.string().min(1).max(32).describe('One emoji, like "❤️" or "🎉".'),
          message: z.string().max(300).optional().describe('Which of their messages: "last" (default), "last-2", an id, or a few words from it.'),
          remove: z.boolean().optional().describe("Take this reaction back."),
        },
        async (args) => {
          try {
            if (!ctx.react) throw new Error("Reactions aren't available in this session.");
            return { content: [{ type: "text", text: await ctx.react(args) }] };
          } catch (err) {
            return { content: [{ type: "text", text: (err as Error).message || String(err) }], isError: true };
          }
        },
      ),
      tool(
        "background",
        BACKGROUND_DESCRIPTION,
        {
          picture: z.string().max(2000).optional().describe("A picture file on this computer, absolute or relative to this session's folder."),
          strength: z.enum(STRENGTHS).optional().describe('How much of the picture shows: "faint", "soft" (default) or "clear".'),
          position: z.string().max(40).optional().describe('Which part stays in view: "top", "bottom left", "30% 70%"… Default the middle.'),
          remove: z.boolean().optional().describe("Take the background away."),
        },
        async (args) => {
          try {
            const sessionId = ctx.sessionId?.();
            if (!sessionId) throw new BackdropError("This session has no id yet: try again once the turn has started.");
            const store = backdrops();
            if (args.remove) {
              return { content: [{ type: "text", text: store.clear(sessionId) ? "Took the background picture away. The conversation shows Resonant's plain background again." : "This conversation has no background picture." }] };
            }
            const position = args.position === undefined ? undefined : parsePosition(args.position);
            if (position === null) throw new BackdropError(`Couldn't read position "${args.position}". Use top, bottom, left, right, center, two of them, or "30% 70%".`);
            if (args.picture) {
              const b = await store.fromPath(sessionId, { path: args.picture, cwd: ctx.cwd, strength: args.strength, position, by: "agent" });
              return { content: [{ type: "text", text: `Set ${b.name} as this conversation's background (${b.strength}${b.position ? `, kept in view at ${b.position.x}% ${b.position.y}%` : ""}). The person sees it behind the chat on every page open here, and can change or remove it in the session details.` }] };
            }
            if (args.strength || position) {
              if (!store.get(sessionId)) throw new BackdropError("This conversation has no background picture yet: give picture too.");
              if (args.strength) store.setStrength(sessionId, args.strength);
              if (position) store.setPosition(sessionId, position);
              const b = store.get(sessionId)!;
              const how = b.strength === "faint" ? "faintly" : b.strength === "clear" ? "clearly" : "softly";
              return { content: [{ type: "text", text: `The background now shows ${how}${b.position ? `, with ${b.position.x}% across and ${b.position.y}% down kept in view` : ""}.` }] };
            }
            const now = store.get(sessionId);
            return { content: [{ type: "text", text: now ? `The background is ${now.name} (${now.strength}${now.position ? `, ${now.position.x}% ${now.position.y}% in view` : ""}), set by ${now.by === "agent" ? "you" : "the person"}. Give picture to change it, strength to soften or clear it, position to move it, or remove: true.` : "This conversation has no background picture. Give picture to set one." }] };
          } catch (err) {
            const text = err instanceof BackdropError ? err.message : `Couldn't set the background: ${(err as Error).message || String(err)}`;
            return { content: [{ type: "text", text }], isError: true };
          }
        },
      ),
      gifTool(ctx.gifs),
      tool("space", SPACE_DESCRIPTION, {}, async () => {
        try {
          if (!ctx.space) throw new Error("This session can't look around yet.");
          return { content: [{ type: "text", text: await ctx.space() }] };
        } catch (err) {
          return { content: [{ type: "text", text: (err as Error).message || String(err) }], isError: true };
        }
      }),
      tool("context", CONTEXT_DESCRIPTION, {}, async () => {
        try {
          if (!ctx.context) throw new Error("This session can't measure its context yet.");
          return { content: [{ type: "text", text: await ctx.context() }] };
        } catch (err) {
          return { content: [{ type: "text", text: (err as Error).message || String(err) }], isError: true };
        }
      }),
    ],
  });
}
