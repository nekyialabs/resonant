// Checks of the app's plain logic, which need neither a Simulator nor Xcode's test runner:
//   swiftc Resonant/Models.swift Resonant/FeedMerge.swift Resonant/MarkdownBlocks.swift checks/main.swift -o /tmp/checks && /tmp/checks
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

if failed > 0 {
    print("\(failed) failed")
    exit(1)
}
