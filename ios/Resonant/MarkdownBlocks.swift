import Foundation

/// Claude's replies split into blocks: headings, lists, code, quotes, tables. Plain logic, kept
/// apart from how it's drawn (MarkdownView.swift), so ios/checks can check it without a Simulator.
enum Markdown {
    enum Block: Hashable {
        case heading(level: Int, text: String)
        /// A line all in bold: the heading of what's under it, in everything but its markup.
        case label(String)
        case paragraph(String)
        /// Each item: its marker ("•" or "3."), how deep it sits, and its words.
        case list([Item])
        case code(language: String?, text: String)
        case quote(String)
        case table(header: [String], rows: [[String]])
        case rule
    }

    struct Item: Hashable {
        var marker: String
        var depth: Int
        var text: String
        /// A task list's box: nil for none.
        var done: Bool?
        /// A blank line came before it, so the list is set with more air. An item with several
        /// paragraphs has a blank line between them in its words.
        var spaced = false

        var numbered: Bool { marker.last == "." }
    }

    private final class Blocks {
        let blocks: [Block]
        init(_ blocks: [Block]) { self.blocks = blocks }
    }

    private static let kept = NSCache<NSString, Blocks>()

    /// The text's blocks, worked out once: a row is drawn many times, and its text stays the same.
    static func read(_ text: String) -> [Block] {
        let key = NSString(string: text)
        if let found = kept.object(forKey: key) { return found.blocks }
        let blocks = Self.blocks(text)
        kept.setObject(Blocks(blocks), forKey: key)
        return blocks
    }

    /// Splits the text into blocks, line by line (enough of CommonMark for what Claude writes).
    static func blocks(_ text: String) -> [Block] {
        var out: [Block] = []
        var paragraph: [String] = []
        var items: [Item] = []
        var quote: [String] = []
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var i = 0
        var afterBlank = false

        func flush() {
            if let first = paragraph.first, let label = label(first) { out.append(.label(label)); paragraph.removeFirst() }
            if !paragraph.isEmpty { out.append(.paragraph(joined(paragraph))); paragraph = [] }
            if !items.isEmpty { out.append(.list(items)); items = [] }
            if !quote.isEmpty { out.append(.quote(quote.joined(separator: "\n"))); quote = [] }
        }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            // Fenced code: ``` or ~~~, kept exactly as written.
            if isFence(line) {
                flush()
                let fence = String(trimmed.prefix(3))
                let language = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                // Inside a list the fence is indented, and its lines with it.
                let indent = line.prefix { $0 == " " }.count
                var code: [String] = []
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                    code.append(String(lines[i].dropFirst(min(indent, lines[i].prefix { $0 == " " }.count))))
                    i += 1
                }
                out.append(.code(language: language.isEmpty ? nil : language, text: code.joined(separator: "\n")))
                i += 1
                continue
            }

            if trimmed.isEmpty {
                i += 1
                // A list goes on after a blank line when more of it follows.
                if let last = items.indices.last, let next = lines[i...].first(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) {
                    if let item = listItem(next) {
                        if item.depth > 0 || item.numbered == items[0].numbered { afterBlank = true; continue }
                    } else if next.hasPrefix("  ") || next.hasPrefix("\t"), !isFence(next) {
                        items[last].text += "\n\n"
                        items[last].spaced = true
                        continue
                    }
                }
                flush()
                continue
            }

            // Headings.
            if let hashes = trimmed.firstIndex(where: { $0 != "#" }), trimmed.hasPrefix("#"),
               trimmed[hashes] == " ", trimmed.distance(from: trimmed.startIndex, to: hashes) <= 6 {
                flush()
                let level = trimmed.distance(from: trimmed.startIndex, to: hashes)
                out.append(.heading(level: level, text: String(trimmed[hashes...]).trimmingCharacters(in: .whitespaces)))
                i += 1
                continue
            }

            // A rule: ---, ***, ___ (a line of three or more).
            let ruleChars = Set(trimmed.filter { !$0.isWhitespace })
            if trimmed.count >= 3, ruleChars.count == 1, let c = ruleChars.first, "-*_".contains(c) {
                flush()
                out.append(.rule)
                i += 1
                continue
            }

            // Tables: a header row, a |---| row, then rows.
            if trimmed.hasPrefix("|"), i + 1 < lines.count, isTableDivider(lines[i + 1]) {
                flush()
                let header = cells(trimmed)
                var rows: [[String]] = []
                i += 2
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("|") {
                    rows.append(cells(lines[i].trimmingCharacters(in: .whitespaces)))
                    i += 1
                }
                out.append(.table(header: header, rows: rows))
                continue
            }

            // Quotes.
            if trimmed.hasPrefix(">") {
                if !paragraph.isEmpty || !items.isEmpty { flush() }
                quote.append(String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces))
                i += 1
                continue
            }

            // List items: -, *, + or 1. / 1), indented for depth.
            if var item = listItem(line) {
                if !paragraph.isEmpty || !quote.isEmpty { flush() }
                item.spaced = afterBlank && !items.isEmpty
                afterBlank = false
                items.append(item)
                i += 1
                continue
            }

            // A line under a list item, indented: more of that item.
            if !items.isEmpty, line.first == " " || line.first == "\t" {
                items[items.count - 1].text += (items[items.count - 1].text.hasSuffix("\n\n") ? "" : " ") + trimmed
                i += 1
                continue
            }

            if !items.isEmpty || !quote.isEmpty { flush() }
            paragraph.append(line)
            i += 1
        }
        flush()
        return out
    }

    private static func isFence(_ line: String) -> Bool {
        let t = line.drop { $0 == " " || $0 == "\t" }
        return t.hasPrefix("```") || t.hasPrefix("~~~")
    }

    /// The words of a line that is bold from end to end, or nil.
    private static func label(_ line: String) -> String? {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard t.count > 4, t.hasPrefix("**"), t.hasSuffix("**") else { return nil }
        let inside = t.dropFirst(2).dropLast(2)
        guard !inside.contains("**"), !inside.hasPrefix("*"), !inside.hasSuffix("*") else { return nil }
        return String(inside)
    }

    /// A paragraph's lines as one text. A long line was broken only to fit a page, so it runs on
    /// into the next, as on the web page; a short one (a poem, an address) keeps its break.
    private static func joined(_ lines: [String]) -> String {
        var out = ""
        for (index, line) in lines.enumerated() {
            let words = line.trimmingCharacters(in: .whitespaces)
            guard index < lines.count - 1 else { return out + words }
            let kept = line.hasSuffix("  ") || line.count < 60
            out += words + (kept ? "\n" : " ")
        }
        return out
    }

    private static func listItem(_ line: String) -> Item? {
        let indent = line.prefix { $0 == " " || $0 == "\t" }.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
        let rest = line.drop { $0 == " " || $0 == "\t" }
        var marker: String
        var words: Substring
        if let first = rest.first, "-*+".contains(first), rest.dropFirst().first == " " {
            marker = "•"
            words = rest.dropFirst(2)
        } else {
            let digits = rest.prefix { $0.isNumber }
            guard !digits.isEmpty, digits.count <= 3 else { return nil }
            let after = rest.dropFirst(digits.count)
            guard let dot = after.first, dot == "." || dot == ")", after.dropFirst().first == " " else { return nil }
            marker = String(digits) + "."
            words = after.dropFirst(2)
        }
        var done: Bool?
        if words.hasPrefix("[ ] ") { done = false; words = words.dropFirst(4) }
        else if words.lowercased().hasPrefix("[x] ") { done = true; words = words.dropFirst(4) }
        if done != nil { marker = "" }
        return Item(marker: marker, depth: min(indent / 2, 4), text: String(words), done: done)
    }

    private static func isTableDivider(_ line: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        return t.hasPrefix("|") && t.contains("-") && t.allSatisfy { "|-: ".contains($0) }
    }

    private static func cells(_ row: String) -> [String] {
        var t = Substring(row)
        if t.hasPrefix("|") { t = t.dropFirst() }
        if t.hasSuffix("|") { t = t.dropLast() }
        return t.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
    }
}
