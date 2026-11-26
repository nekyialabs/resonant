import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

// The artifact tool Clod gives every session it runs. Claude calls it to put something in
// front of the person: "show" draws it inline in the conversation once (a chart, a
// diagram, a mockup); "keep" adds a card that opens in the side panel and gets a new
// version each time Claude calls again with the same id (a plan, a doc, a page).
//
// Nothing is stored here: the tool call itself, saved in the session's transcript, is the
// artifact. The page reads every call back from the transcript, so artifacts belong to
// their session and survive restarts, forks and reloads.

export const ARTIFACT_SERVER = "clod";
export const ARTIFACT_TOOL = `mcp__${ARTIFACT_SERVER}__artifact`;

const DESCRIPTION = `Show the person something in Clod, the web page they're using to talk to you.

mode "show": draws it once, inline in the conversation, above your reply. For things looked at once: a chart, a diagram, a table of numbers, a quick mockup.
mode "keep": adds a card to the conversation that opens beside the chat, with versions. For things the person comes back to: a plan, a document, a page, a component. To make a new version, call again with the same id and the whole new content.

type "html": a fragment or a full page. It runs in a sandbox with scripts allowed but no network access except https scripts, styles, images and fonts. Lay it out for a column about 720px wide: no page background (it sits on the conversation), no outer card or title banner, 16px padding on inner boxes, var(--radius) corners, fixed pixel heights for charts, never vh units. Clod's theme is set as CSS variables on :root, and follows light and dark mode: --bg, --bg-2, --bg-3, --surface, --text, --text-2, --text-3, --line, --line-2, --amber (Claude's accent), --lavender (the person's), --add, --del, --chart-1 to --chart-6, --radius, --font-serif, --font-sans, --font-mono. Use them instead of your own colours.
type "svg": one <svg> element; the same variables apply.
type "markdown": rendered in Clod's own typography.
type "code": shown as source; set language.

The person sees errors your page throws, so check it works.`;

export function artifactServer() {
  return createSdkMcpServer({
    name: ARTIFACT_SERVER,
    version: "1.0.0",
    alwaysLoad: true,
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
    ],
  });
}
