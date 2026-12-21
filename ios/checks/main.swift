// Checks of the app's plain logic, which need neither a Simulator nor Xcode's test runner:
//   swiftc Resonant/Models.swift Resonant/FeedMerge.swift checks/main.swift -o /tmp/checks && /tmp/checks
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

if failed > 0 {
    print("\(failed) failed")
    exit(1)
}
