import SwiftUI

/// Claude's replies, read as Markdown: headings, lists (nested too), code blocks, quotes, tables
/// and rules as blocks (MarkdownBlocks.swift), with bold, italics, code and links inside them. Set
/// like the web page's reading column: Lora, open lines, and clear gaps between paragraphs.
struct MarkdownView: View {
    let text: String
    /// Still being written: each version is drawn once, so it isn't worth keeping.
    var growing = false

    var body: some View {
        let blocks = growing ? Markdown.blocks(text) : Markdown.read(text)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                BlockView(block: block)
                    .padding(.top, index == 0 ? 0 : Markdown.Reading.gap(blocks[index - 1], block))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension Markdown {
    /// The sizes and gaps of the web page's reading column (.a-prose and .md in web/src/styles.css).
    enum Reading {
        static let size: CGFloat = 15.5
        /// Lines are 1.7 times the size apart; Lora itself takes 1.28 of that.
        static let leading: CGFloat = 6.5
        static let paragraph: CGFloat = 18
        static let item: CGFloat = 9.5
        static let headings: [CGFloat] = [21, 18.5, 16.5, 15.5]

        /// The gap between two blocks: a heading or label sits by what it's about.
        static func gap(_ above: Block, _ below: Block) -> CGFloat {
            switch (above, below) {
            case (.heading, _): 10
            case (.label, _): 10
            case (_, .heading), (_, .label): 24
            case (.code, _), (_, .code), (.quote, _), (_, .quote), (.table, _), (_, .table), (.rule, _), (_, .rule): 15
            default: paragraph
            }
        }
    }

    /// Bold, italics, code, strikethrough and links in a block of prose, in the reading face.
    static func prose(_ text: String, size: CGFloat = Reading.size, weight: Theme.SerifWeight = .regular) -> AttributedString {
        var out = parsed(text)
        for run in out.runs {
            guard var intent = run.inlinePresentationIntent else { continue }
            if intent.contains(.code) {
                code(&out[run.range], .footnote)
            } else if intent.contains(.stronglyEmphasized) || intent.contains(.emphasized) {
                // Lora's own bold and italic, by name; left to the intent, the system would slant
                // or thicken the regular one.
                let strong = intent.contains(.stronglyEmphasized)
                out[run.range].font = Theme.serif(size, weight: strong ? .semibold : weight, italic: intent.contains(.emphasized))
                intent.remove(.stronglyEmphasized)
                intent.remove(.emphasized)
                out[run.range].inlinePresentationIntent = intent
            }
        }
        return out
    }

    /// The same in the system's face at a small size, for tables.
    static func cell(_ text: String) -> AttributedString {
        var out = parsed(text)
        for run in out.runs where run.inlinePresentationIntent?.contains(.code) == true { code(&out[run.range], .caption) }
        return out
    }

    private static func parsed(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }

    /// Code among words: smaller than they are, in amber on a faint ground.
    private static func code(_ words: inout AttributedSubstring, _ style: Font.TextStyle) {
        words.font = .system(style, design: .monospaced)
        words.foregroundColor = Theme.amberBright
        words.backgroundColor = Theme.codeGround
    }
}

private struct BlockView: View {
    let block: Markdown.Block

    var body: some View {
        switch block {
        case let .heading(level, text):
            let size = Markdown.Reading.headings[min(max(level, 1), 4) - 1]
            Text(Markdown.prose(text, size: size, weight: level <= 3 ? .medium : .semibold))
                .font(Theme.serif(size, weight: level <= 3 ? .medium : .semibold))
                .foregroundStyle(Theme.text)
                .textSelection(.enabled)
                .accessibilityAddTraits(.isHeader)
        case let .label(text):
            Prose(text: text, weight: .semibold)
        case let .paragraph(text):
            Prose(text: text)
        case let .list(items):
            ListBlock(items: items)
        case let .code(language, text):
            VStack(alignment: .leading, spacing: 6) {
                if let language {
                    Text(language).font(.caption2.weight(.semibold)).foregroundStyle(Theme.muted)
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(text)
                        .font(.system(.caption, design: .monospaced))
                        .lineSpacing(4)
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
            Prose(text: text, color: Theme.soft)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(Theme.surface.opacity(0.7), in: .rect(cornerRadius: 10))
        case let .table(header, rows):
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 8) {
                    GridRow {
                        ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                            AtMost(width: 240) { Text(Markdown.cell(cell)).font(.footnote.weight(.semibold)) }
                        }
                    }
                    Divider().gridCellUnsizedAxes(.horizontal)
                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                AtMost(width: 240) { Text(Markdown.cell(cell)).font(.footnote) }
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
}

/// A paragraph in the reading face, set as on the web page.
private struct Prose: View {
    let text: String
    var weight = Theme.SerifWeight.regular
    var color = Theme.text
    @ScaledMetric(relativeTo: .body) private var leading = Markdown.Reading.leading

    var body: some View {
        Text(Markdown.prose(text, weight: weight))
            .font(Theme.serif(Markdown.Reading.size, weight: weight))
            .lineSpacing(leading)
            .foregroundStyle(color)
            .tint(Theme.amberBright)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ListBlock: View {
    let items: [Markdown.Item]
    @ScaledMetric(relativeTo: .body) private var margin: CGFloat = 20

    var body: some View {
        let gap = items.contains { $0.spaced } ? Markdown.Reading.paragraph : Markdown.Reading.item
        VStack(alignment: .leading, spacing: gap) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let done = item.done {
                        Image(systemName: done ? "checkmark.square.fill" : "square")
                            .font(.subheadline)
                            .foregroundStyle(done ? Theme.done : Theme.muted)
                    } else {
                        Text(item.depth > 0 && item.marker == "•" ? "◦" : item.marker)
                            .font(Theme.serif(Markdown.Reading.size))
                            .foregroundStyle(Theme.soft)
                            .frame(minWidth: margin, alignment: .trailing)
                    }
                    VStack(alignment: .leading, spacing: Markdown.Reading.paragraph) {
                        ForEach(Array(item.text.components(separatedBy: "\n\n").enumerated()), id: \.offset) { _, part in
                            Prose(text: part)
                        }
                    }
                }
                .padding(.leading, CGFloat(item.depth) * 20)
            }
        }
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
