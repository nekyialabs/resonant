import SwiftUI

/// Claude's replies, read as Markdown: headings, lists (nested too), code blocks, quotes, tables
/// and rules as blocks, with bold, italics, code and links inside them. Reading face for prose,
/// a monospaced inset for code.
struct MarkdownView: View {
    let text: String
    /// Still being written: each version is drawn once, so it isn't worth keeping.
    var growing = false

    var body: some View {
        let blocks = growing ? Markdown.blocks(text) : Markdown.read(text)
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                BlockView(block: block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

enum Markdown {
    enum Block: Hashable {
        case heading(level: Int, text: String)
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
    }

    private final class Blocks {
        let blocks: [Block]
        init(_ blocks: [Block]) { self.blocks = blocks }
    }

    private static let kept = NSCache<NSString, Blocks>()

    /// The text's blocks, worked out once: a row is drawn many times, and its text stays the same.
    static func read(_ text: String) -> [Block] {
        if let found = kept.object(forKey: text as NSString) { return found.blocks }
        let blocks = Self.blocks(text)
        kept.setObject(Blocks(blocks), forKey: text as NSString)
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

        func flush() {
            if !paragraph.isEmpty { out.append(.paragraph(paragraph.joined(separator: "\n"))); paragraph = [] }
            if !items.isEmpty { out.append(.list(items)); items = [] }
            if !quote.isEmpty { out.append(.quote(quote.joined(separator: "\n"))); quote = [] }
        }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            // Fenced code: ``` or ~~~, kept exactly as written.
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") {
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
                flush()
                i += 1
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
            if let item = listItem(line) {
                if !paragraph.isEmpty || !quote.isEmpty { flush() }
                items.append(item)
                i += 1
                continue
            }

            // A line under a list item, indented: more of that item.
            if !items.isEmpty, line.first == " " || line.first == "\t" {
                items[items.count - 1].text += " " + trimmed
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

    /// Bold, italics, code, strikethrough and links inside a block.
    /// style: the text style around it, which code follows in size.
    static func inline(_ text: String, style: Font.TextStyle = .body) -> AttributedString {
        var out = (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
        // Inline code in the monospaced face, on a faint ground.
        let code = out.runs.filter { $0.inlinePresentationIntent?.contains(.code) == true }.map(\.range)
        for range in code {
            out[range].font = .system(style, design: .monospaced)
            out[range].backgroundColor = Theme.inset
        }
        return out
    }
}

private struct BlockView: View {
    let block: Markdown.Block

    var body: some View {
        switch block {
        case let .heading(level, text):
            Text(Markdown.inline(text))
                .font(level <= 1 ? Theme.serif(23).weight(.semibold) : level == 2 ? Theme.serif(20).weight(.semibold) : .headline)
                .foregroundStyle(Theme.text)
                .padding(.top, level <= 2 ? 6 : 2)
        case let .paragraph(text):
            prose(text)
        case let .list(items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if let done = item.done {
                            Image(systemName: done ? "checkmark.square.fill" : "square")
                                .foregroundStyle(done ? Theme.done : Theme.muted)
                        } else {
                            Text(item.marker)
                                .font(Theme.serif(17))
                                .foregroundStyle(Theme.amber)
                                .frame(minWidth: 14, alignment: .trailing)
                        }
                        prose(item.text)
                    }
                    .padding(.leading, CGFloat(item.depth) * 18)
                }
            }
        case let .code(language, text):
            VStack(alignment: .leading, spacing: 6) {
                if let language {
                    Text(language).font(.caption2.weight(.semibold)).foregroundStyle(Theme.muted)
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(text)
                        .font(.system(.footnote, design: .monospaced))
                        .foregroundStyle(Theme.text)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.inset, in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line))
        case let .quote(text):
            prose(text, color: Theme.muted)
                .italic()
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Theme.inset.opacity(0.6), in: .rect(cornerRadius: 10))
        case let .table(header, rows):
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 8) {
                    GridRow {
                        ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                            AtMost(width: 240) { Text(Markdown.inline(cell, style: .footnote)).font(.footnote.weight(.semibold)) }
                        }
                    }
                    Divider().gridCellUnsizedAxes(.horizontal)
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                AtMost(width: 240) { Text(Markdown.inline(cell, style: .footnote)).font(.footnote) }
                            }
                        }
                    }
                }
                .padding(12)
            }
            .background(Theme.surface, in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line))
        case .rule:
            Rectangle().fill(Theme.line).frame(height: 1).padding(.vertical, 4)
        }
    }

    private func prose(_ text: String, color: Color = Theme.text) -> some View {
        Text(Markdown.inline(text))
            .font(Theme.serif(17))
            .lineSpacing(3)
            .foregroundStyle(color)
            .tint(Theme.amber)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// As wide as its content wants, up to a limit, where it wraps. A table scrolls sideways, so its
/// cells are offered any width at all, and a sentence in one would run on in a single line.
private struct AtMost: Layout {
    let width: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        guard let cell = subviews.first else { return .zero }
        let ideal = cell.sizeThatFits(.unspecified)
        return ideal.width <= width ? ideal : cell.sizeThatFits(ProposedViewSize(width: width, height: nil))
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: min(bounds.width, width), height: bounds.height))
    }
}
