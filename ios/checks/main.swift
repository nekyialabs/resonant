// Checks of the app's plain logic, which need neither a Simulator nor Xcode's test runner:
//   swiftc Resonant/Models.swift Resonant/FeedMerge.swift Resonant/MarkdownBlocks.swift Resonant/WorkFolding.swift checks/main.swift -o /tmp/checks && /tmp/checks
import Foundation

var failed = 0

func check(_ what: String, _ got: [String], _ want: [String]) {
    if got == want {
        print("ok    \(what)")
    } else {
        failed += 1
        print("FAIL  \(what)\n      got  \(got)\n      want \(want)")
    }
}

func row(_ id: String, kind: String = "agent", state: String? = nil) -> FeedRow {
    var row = FeedRow(id: id, kind: kind, text: id)
    row.state = state
    return row
}

func rows(_ ids: String...) -> [FeedRow] { ids.map { row($0) } }

func ids(_ result: FeedMerge.Result) -> [String] { result.rows.map(\.id) }

check("a first page is the conversation",
      ids(FeedMerge.merge(page: rows("a", "b"), old: [], live: [], keepEarlier: false)), ["a", "b"])

check("a saved copy gives way to the page",
      ids(FeedMerge.merge(page: rows("c", "d", "e"), old: rows("a", "b", "c"), live: [], keepEarlier: false)), ["c", "d", "e"])

check("pages above stay above when the newest is read again",
      ids(FeedMerge.merge(page: rows("c", "d", "e"), old: rows("a", "b", "c", "d"), live: [], keepEarlier: true)), ["a", "b", "c", "d", "e"])

check("without an overlap there may be a gap, so the old rows go",
      ids(FeedMerge.merge(page: rows("x", "y"), old: rows("a", "b"), live: ["b"], keepEarlier: true)), ["x", "y"])

check("what only the socket brought keeps its place",
      ids(FeedMerge.merge(page: rows("a", "b", "c"), old: rows("a", "end", "b"), live: ["end", "b"], keepEarlier: true)), ["a", "end", "b", "c"])

check("what came while the page was read goes after it",
      ids(FeedMerge.merge(page: rows("a", "b"), old: rows("b", "c"), live: ["c"], new: ["c"], keepEarlier: false)), ["a", "b", "c"])

check("on a first page too, with nothing it came after",
      ids(FeedMerge.merge(page: rows("a", "b"), old: rows("c"), live: ["c"], new: ["c"], keepEarlier: false)), ["a", "b", "c"])

check("a message taken back in the conversation doesn't return",
      ids(FeedMerge.merge(page: rows("a"), old: rows("a", "b"), live: [], keepEarlier: true)), ["a"])

let compact = FeedMerge.merge(page: [row("a"), row("saved", kind: "compact")], old: [row("a"), row("live", kind: "compact")], live: ["live"], keepEarlier: true)
check("a compaction shows once", ids(compact), ["a", "saved"])

let step = FeedMerge.merge(page: [row("t", kind: "tool", state: "running")], old: [row("t", kind: "tool", state: "done")], live: ["t"], keepEarlier: true)
check("a finished step doesn't start running again", step.rows.compactMap(\.state), ["done"])

// How replies are read (MarkdownBlocks.swift): each block as a short line.
func read(_ text: String) -> [String] {
    Markdown.blocks(text).map { block in
        switch block {
        case let .heading(level, text): "h\(level) \(text)"
        case let .label(text): "label \(text)"
        case let .paragraph(text): "p \(text)"
        case let .list(items): "list " + items.map { "\($0.depth)\($0.marker)\($0.spaced ? "+" : "") \($0.text)" }.joined(separator: " | ")
        case let .code(_, text): "code \(text)"
        case let .quote(text): "quote \(text)"
        case let .table(header, rows): "table \(header.count)x\(rows.count)"
        case .rule: "rule"
        }
    }
}

check("a bold line heads the words under it", read("**Bed C**\nDry by noon."), ["label Bed C", "p Dry by noon."])
check("bold at the start of a line is only bold", read("**Bed C** is dry, **Bed D** is wet"), ["p **Bed C** is dry, **Bed D** is wet"])
check("two bold words make no label", read("**Bed C** and **Bed D**"), ["p **Bed C** and **Bed D**"])
check("a line broken to fit a page runs on",
      read("The timer runs at half past eleven, when the bed is in full sun and\nmost of it is gone."),
      ["p The timer runs at half past eleven, when the bed is in full sun and most of it is gone."])
check("short lines keep their breaks", read("Beans\nSquash\nHerbs"), ["p Beans\nSquash\nHerbs"])
check("a list with blank lines stays one list", read("1. Move it\n\n2. Close the valve\n\n   Once, by hand.\n\n3. Wait"),
      ["list 01. Move it | 02.+ Close the valve\n\nOnce, by hand. | 03.+ Wait"])
check("a list ends where the words go on", read("- Beans\n- Squash\n\nThat's all."), ["list 0• Beans | 0• Squash", "p That's all."])
check("another kind of list is another list", read("- Beans\n\n1. Dig"), ["list 0• Beans", "list 01. Dig"])
check("code under a list item is code", read("- Run it\n\n  ```sh\n  npm test\n  ```"), ["list 0• Run it", "code npm test"])

// How work folds (WorkFolding.swift): each block as a short line.
func fold(_ rows: [FeedRow], live: Bool = false, kept: Set<String> = []) -> [String] {
    WorkFolding.blocks(rows, live: live, kept: kept).map { block in
        switch block {
        case let .row(row): row.id
        case let .work(work): work.live ? "steps " + work.rows.map(\.id).joined(separator: " ") : work.label
        }
    }
}

let turn = [row("ask", kind: "you"), row("t1", kind: "thinking"), row("t2", kind: "tool"), row("t3", kind: "tool"), row("reply")]
var end = row("end", kind: "end")
end.ok = true
end.durationMs = 48200

check("work folds into a line above its reply", fold(turn), ["ask", "Worked · 2 steps", "reply"])
check("and says how long the turn took", fold(turn + [end]), ["ask", "Worked for 48s", "reply"])
check("a running turn shows its steps", fold(turn + [row("t4", kind: "tool")], live: true), ["ask", "steps t1 t2 t3", "reply", "steps t4"])
check("only the last turn runs", fold(turn + [row("ask2", kind: "you"), row("t4", kind: "tool")], live: true),
      ["ask", "Worked · 2 steps", "reply", "ask2", "steps t4"])
check("a turn kept open stays open", fold(turn, kept: ["ask"]), ["ask", "steps t1 t2 t3", "reply"])
check("each piece of work folds above its own reply", fold(turn + [row("t4", kind: "tool"), row("reply2"), end]),
      ["ask", "Worked · 2 steps", "reply", "Worked · 1 step", "reply2"])
check("only thinking", fold([row("ask", kind: "you"), row("t", kind: "thinking"), row("reply")]), ["ask", "Thought it over", "reply"])
check("a file stays on show", fold([row("t", kind: "tool"), row("f", kind: "file"), row("reply")]), ["Worked · 1 step", "f", "reply"])
check("a notice comes after the turn", fold([row("t", kind: "tool"), row("n", kind: "notice"), row("reply")]), ["Worked · 1 step", "reply", "n"])
var broken = end
broken.ok = false
check("a turn that failed says so", fold([row("ask", kind: "you"), broken]), ["ask", "end"])
check("folded work counts as one when earlier rows are held back",
      [2, 3, 4].map { String(WorkFolding.start(turn + turn.map { row("b" + $0.id, kind: $0.kind) }, showing: $0, live: false)) }, ["6", "5", "4"])
check("a running turn's steps count one by one", [2, 4].map { String(WorkFolding.start(turn, showing: $0, live: true)) }, ["3", "1"])
check("a long turn says minutes", [WorkFolding.time(119_800), WorkFolding.time(4200)], ["2m 0s", "4.2s"])
check("tools read as words", [ToolWords.verb("Bash", running: false), ToolWords.verb("mcp__garden__look_up", running: true)], ["Ran", "garden · look_up"])

if failed > 0 {
    print("\(failed) failed")
    exit(1)
}
