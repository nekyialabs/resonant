import SwiftUI

/// A conversation, read live: the rows the server's message feed hands over, drawn as they come,
/// over the session's background picture when it has one.
struct ConversationView: View {
    /// Handed over by the app, which keeps it: coming back shows it as it was, in the first frame.
    let model: ConversationModel
    @Environment(AppModel.self) private var app
    @State private var details = false

    private var ref: SessionRef { model.ref }

    var body: some View {
        Conversation(model: model)
            .environment(model)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.hidden, for: .tabBar)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Details", systemImage: "info.circle") { details = true }
                }
            }
            .sheet(isPresented: $details) {
                DetailsSheet(model: model).environment(model)
            }
            .task {
                await model.start()
                if UserDefaults.standard.string(forKey: "sheet") == "details" { details = true }
                if app.demo, let words = UserDefaults.standard.string(forKey: "send") {
                    // `-send <words>`: sends a message by itself (the flip-book of sending).
                    try? await Task.sleep(for: .seconds(1.5))
                    model.text = words
                    try? await Task.sleep(for: .milliseconds(600))
                    model.send()
                }
            }
            .onDisappear { model.leave() }
    }

    /// The title as the list has it now (renamed in details, say).
    private var title: String {
        let now = app.sessions[ref.machine]?.first { $0.sessionId == ref.sessionId }?.title ?? ref.title
        return now.isEmpty ? "Untitled" : now
    }
}

private struct Conversation: View {
    @Bindable var model: ConversationModel
    @State private var position = ScrollPosition(edge: .bottom)
    /// A finger (or its throw) is moving the reading, not the app.
    @State private var scrolling = false
    /// The reading keeps its distance from the end while rows go in above it.
    @State private var growingAbove = false
    /// The message box has been laid out, so the reading knows where its end is.
    @State private var boxed = false
    @FocusState private var writing: Bool

    var body: some View {
        ScrollView {
            // Not lazy: a lazy stack guesses the height of what it hasn't drawn, and the reading
            // jumps each time a guess is corrected. The model hands over a window of rows instead.
            VStack(alignment: .leading, spacing: 14) {
                if boxed && model.hasEarlier && !model.rows.isEmpty {
                    EarlierButton(loading: model.loadingEarlier) {
                        Task {
                            growingAbove = true
                            await model.showEarlier()
                            try? await Task.sleep(for: .milliseconds(100))
                            growingAbove = false
                        }
                    }
                }
                if boxed {
                    ForEach(model.shown) { block in
                        switch block {
                        case let .row(row): RowView(row: row)
                        case let .work(work): WorkGroup(work: work)
                        }
                    }
                    DraftRow(model: model)
                    Waiting(model: model)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            // At the end, the last line stands clear of the fade above the message box.
            .padding(.bottom, ReadingFade.height + 4)
            // Full width even with nothing in it yet: the scroll view takes its content's width,
            // and the background behind it would be a narrow strip until the rows came.
            .frame(maxWidth: .infinity)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom)
        // At the newest message, the reading stays there as rows come. Further up, or with a row
        // just opened, what you're reading stays where it is.
        .defaultScrollAnchor(model.following || growingAbove ? .bottom : .top, for: .sizeChanges)
        .onScrollPhaseChange { _, phase in
            scrolling = phase == .interacting || phase == .decelerating || phase == .tracking
        }
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.visibleRect.maxY >= geometry.contentSize.height + geometry.contentInsets.bottom - 60
        } action: { _, atEnd in
            // Only you leave the end: rows coming in don't count as scrolling away from it.
            if atEnd { model.following = true } else if scrolling { model.following = false }
        }
        // Rows go in once the message box is there (at once, in practice). Laid out without it, a
        // conversation you come back to would slide in with its last lines behind the box, and jump
        // up when it landed. More than 40 points: the home indicator alone takes 34.
        .onScrollGeometryChange(for: Bool.self) { $0.contentInsets.bottom > 40 } action: { _, there in
            if there { boxed = true }
        }
        .task {
            // Whatever the box does, the conversation shows.
            try? await Task.sleep(for: .milliseconds(300))
            boxed = true
        }
        // Following means at the end, also when the box or the bars change height.
        .onScrollGeometryChange(for: CGFloat.self) { geometry in
            geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY
        } action: { _, below in
            if below > 1 && model.following && !scrolling { position.scrollTo(edge: .bottom) }
        }
        // Earlier rows went in above: move down by as much as they're tall. A scroll position counts
        // from below the bar, a content offset from the top of the screen.
        .onScrollGeometryChange(for: Extent.self) { geometry in
            Extent(height: geometry.contentSize.height, top: geometry.contentOffset.y + geometry.contentInsets.top)
        } action: { before, now in
            guard growingAbove, !model.following, now.height > before.height else { return }
            position.scrollTo(y: before.top + now.height - before.height)
        }
        .onChange(of: model.outgoing.count) { before, now in
            if now > before { withAnimation(.snappy) { position.scrollTo(edge: .bottom) } }
        }
        .task {
            // `-showRow <n>`: opens a made-up conversation at one of its rows (the screenshots).
            guard UserDefaults.standard.bool(forKey: "demo"), let index = UserDefaults.standard.string(forKey: "showRow").flatMap(Int.init) else { return }
            try? await Task.sleep(for: .seconds(1))
            guard let row = model.shown[safe: index] else { return }
            model.following = false
            position.scrollTo(id: row.id, anchor: .top)
        }
        .refreshable { await model.load() }
        .mask { ReadingFade() }
        .background(BackdropBackground(model: model))
        // The keyboard follows a pull down on the conversation and goes with it; bouncing always,
        // so a short conversation can be pulled too. A tap on the reading puts it away as well,
        // but only the message box's: a tap into an answer's own field opens the keyboard there.
        .scrollBounceBehavior(.always, axes: .vertical)
        .scrollDismissesKeyboard(.interactively)
        .simultaneousGesture(TapGesture().onEnded { if writing { writing = false } })
        .overlay { Opening(model: model) }
        .overlay(alignment: .top) {
            if let since = model.offlineSince {
                OfflineNote(since: since)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Theme.surface, in: .capsule)
                    .overlay(Capsule().strokeBorder(Theme.line))
                    .fixedSize()
                    .padding(.top, 6)
            }
        }
        .safeAreaInset(edge: .bottom) {
            Composer(model: model, focused: $writing)
        }
    }
}

/// What shows of the reading: all of it, fading out just above the message box. Glass alone let the
/// lines under it run through the box's words, and show again below it. The words fade, not the
/// page, so a session's picture carries on behind the box.
private struct ReadingFade: View {
    static let height: CGFloat = 18

    var body: some View {
        VStack(spacing: 0) {
            Color.black
            LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                .frame(height: Self.height)
        }
        .ignoresSafeArea(edges: [.top, .horizontal])
    }
}

/// How tall the conversation is, and how far down it you are.
private struct Extent: Equatable {
    var height: CGFloat
    var top: CGFloat
}

private struct EarlierButton: View {
    let loading: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            // The words keep their place while it loads, so the button doesn't change size.
            Text("Show earlier")
                .opacity(loading ? 0 : 1)
                .overlay { if loading { ProgressView() } }
        }
        .buttonStyle(.bordered)
        .tint(Theme.amber)
        .disabled(loading)
        .frame(maxWidth: .infinity)
    }
}

/// Claude's reply as it's written: a view of its own, so the rows above aren't looked at again
/// with every few words.
private struct DraftRow: View {
    let model: ConversationModel

    var body: some View {
        if !model.draft.isEmpty {
            // Set as the finished reply is (AgentText), so nothing moves when it becomes one.
            MarkdownView(text: model.draft, growing: true)
                .padding(.vertical, 4)
        }
    }
}

/// Under the rows: what waits for you, your messages on their way, and whether Claude is working.
private struct Waiting: View {
    let model: ConversationModel

    var body: some View {
        ForEach(model.loosePermissions) { ask in
            Card { ApprovalCard(ask: ask, standalone: true) }
        }
        ForEach(model.elicitations) { ask in
            ElicitationCard(ask: ask)
        }
        ForEach(model.outgoing) { item in
            OutgoingRow(item: item)
        }
        ForEach(model.queue) { item in
            QueuedRow(item: item)
        }
        // There for the whole turn, also under a reply being written: coming and going with each
        // step, it would push the reading up and down.
        if model.working && model.permissions.isEmpty && !model.rows.isEmpty {
            WorkingLine()
        }
        if model.elsewhere {
            DimLine(icon: "macwindow.on.rectangle", text: "Open in another app on that machine. Close it there before you send from here.")
        }
        if let notice = model.notice {
            DimLine(icon: "exclamationmark.triangle", text: notice, warning: true)
        }
    }
}

/// Before there's anything to read: a spinner when it takes a moment, or why it didn't open.
/// Over the conversation, not in it, so nothing moves when the rows come.
private struct Opening: View {
    let model: ConversationModel

    var body: some View {
        if model.rows.isEmpty {
            if let error = model.error {
                ContentUnavailableView {
                    Label("Couldn't open it", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(error)
                } actions: {
                    Button("Try again") { Task { await model.load() } }
                        .buttonStyle(.bordered)
                        .tint(Theme.amber)
                }
            } else if model.slow {
                ProgressView()
            }
        }
    }
}

// MARK: Rows

private struct RowView: View {
    let row: FeedRow

    var body: some View {
        switch row.kind {
        case "you": YouRow(row: row)
        case "agent": AgentText(text: row.text ?? "", model: row.modelName)
        case "thinking": ThinkingRow(row: row)
        case "tool": ToolRow(row: row)
        case "question": QuestionRow(row: row)
        case "plan": PlanRow(row: row)
        case "file": Chip(icon: fileIcon, text: row.name ?? "File", detail: row.note)
        case "artifact": Chip(icon: "doc.richtext", text: row.title ?? "Artifact", detail: row.mode == "keep" ? "Kept" : nil)
        case "page": PageRow(row: row)
        case "wake": DimLine(icon: wakeIcon, text: [wakeName, row.why].compactMap { $0 }.joined(separator: " · "))
        case "notice": DimLine(icon: row.warning == true ? "exclamationmark.triangle" : nil, text: row.text ?? "", warning: row.warning == true)
        case "compact": DimLine(icon: "rectangle.compress.vertical", text: row.active == true ? "Compacting…" : row.failed.map { "Compacting failed: \($0)" } ?? "Compacted the conversation")
        case "agent_back": DimLine(icon: "person.crop.circle.badge.checkmark", text: "\(row.description ?? "An agent") reported back")
        case "end": EndRow(row: row)
        default: EmptyView()
        }
    }

    private var fileIcon: String {
        if row.voice == true { return "waveform" }
        switch row.fileKind {
        case "image": return "photo"
        case "audio": return "waveform"
        case "video": return "film"
        case "pdf": return "doc.text"
        default: return "doc"
        }
    }

    private var wakeName: String {
        switch row.source {
        case "routine": return "Routine" + (row.name.map { ": \($0)" } ?? "")
        case "task": return "A background task finished"
        case "command": return row.name ?? "A command"
        default: return "Started from elsewhere"
        }
    }

    private var wakeIcon: String {
        switch row.source {
        case "routine": return "calendar.badge.clock"
        case "task": return "gearshape.2"
        case "command": return "chevron.left.forwardslash.chevron.right"
        default: return "sparkles"
        }
    }
}

/// The person's message: a warm bubble on the right.
private struct YouRow: View {
    let row: FeedRow

    var body: some View {
        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 8) {
                ForEach(Array((row.pictures ?? []).enumerated()), id: \.offset) { index, picture in
                    if let image = Pictures.inline(picture, key: "\(row.id) \(index)") {
                        MessagePicture(image: image)
                    }
                }
                ForEach(Array((row.heard ?? []).enumerated()), id: \.offset) { _, heard in
                    VStack(alignment: .leading, spacing: 4) {
                        Label(heard.voice == true ? "Voice note" + (heard.seconds.map { " · \(Int($0.rounded()))s" } ?? "") : (heard.name ?? "Audio"),
                              systemImage: "waveform")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Theme.amber)
                        let words = heard.words?.map(\.text).joined(separator: " ")
                        if let said = words ?? heard.summary, !said.isEmpty {
                            Text(said).font(.callout)
                        }
                    }
                    .padding(12)
                    .background(Theme.bubble, in: .rect(cornerRadius: 20))
                    .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(Theme.bubbleLine))
                }
                if let text = row.text, !text.isEmpty {
                    MessageBubble(text: text)
                }
                ForEach(row.files ?? [], id: \.self) { name in
                    Chip(icon: "paperclip", text: name)
                }
            }
        }
        .textSelection(.enabled)
        .padding(.vertical, 6)
    }
}

/// The words of a message of yours, on their way or in the conversation.
struct MessageBubble: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.callout)
            .lineSpacing(4.5)
            .foregroundStyle(Theme.text)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Theme.bubble, in: .rect(cornerRadius: 20))
            .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(Theme.bubbleLine))
    }
}

/// A picture in a message of yours.
struct MessagePicture: View {
    let image: UIImage

    var body: some View {
        Image(uiImage: image)
            .resizable()
            .scaledToFit()
            .frame(maxWidth: 220, maxHeight: 260)
            .clipShape(.rect(cornerRadius: 16))
    }
}

/// What Claude said, in the reading face, read as Markdown (MarkdownView.swift).
private struct AgentText: View {
    let text: String
    var model: String?

    var body: some View {
        MarkdownView(text: text)
            .padding(.vertical, 4)
    }
}

/// A piece of Claude's work: its steps while the turn runs, and one line once it's over. A tap on
/// the line shows the steps again.
private struct WorkGroup: View {
    let work: WorkFolding.Work
    @Environment(ConversationModel.self) private var conversation
    @State private var open = Demo.openWork

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if !work.live {
                Button {
                    conversation.following = false
                    withAnimation(.snappy) { open.toggle() }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.semibold))
                            .rotationEffect(.degrees(open ? 90 : 0))
                        Text(work.label).font(.footnote)
                    }
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(open ? "Open" : "Closed")
                .overlay(alignment: .bottom) { Theme.line.frame(height: 1) }
            }
            if work.live || open {
                ForEach(work.rows) { row in
                    RowView(row: row)
                        // Cards among the lines keep some room around them.
                        .padding(.vertical, row.kind == "tool" || row.kind == "thinking" ? 0 : 6)
                }
            }
        }
    }
}

/// One muted line for a step: what it was, and a tap for the rest.
private struct StepLine: View {
    let icon: String
    let verb: String
    var detail: String = ""
    /// The detail is a command or a file, not words.
    var code = false
    var running = false
    var failed = false
    var trailing: String?

    var body: some View {
        HStack(spacing: 10) {
            Group {
                if running { ProgressView().controlSize(.mini) } else { Image(systemName: icon) }
            }
            .font(.footnote)
            .foregroundStyle(failed ? Theme.approval : Theme.muted)
            .frame(width: 20)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verb)
                    .font(.footnote.weight(.medium))
                    .layoutPriority(1)
                Text(detail)
                    .font(code ? .caption.monospaced() : .footnote)
                    .foregroundStyle(Theme.muted)
            }
            .lineLimit(1)
            Spacer(minLength: 0)
            if let trailing {
                Text(trailing)
                    .font(.caption)
                    .foregroundStyle(failed ? Theme.approval : Theme.muted)
                    .fixedSize()
            }
        }
        .frame(minHeight: 32)
        .contentShape(Rectangle())
    }
}

private struct ThinkingRow: View {
    let row: FeedRow
    @Environment(ConversationModel.self) private var conversation
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                conversation.following = false
                withAnimation(.snappy) { open.toggle() }
            } label: {
                StepLine(icon: "brain", verb: "Thought", detail: open ? "" : row.line ?? "")
            }
            .buttonStyle(.plain)
            if open, let text = row.text {
                Text(text)
                    .font(Theme.serif(14.5, italic: true))
                    .lineSpacing(4)
                    .foregroundStyle(Theme.muted)
                    .textSelection(.enabled)
                    .padding(.leading, 30)
                    .padding(.bottom, 8)
            }
        }
    }
}

/// A tool call, folded to one line; a tap shows its output. When Claude asks to use it, the
/// question sits right under it.
private struct ToolRow: View {
    let row: FeedRow
    @Environment(ConversationModel.self) private var conversation
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                conversation.following = false
                withAnimation(.snappy) { open.toggle() }
            } label: {
                StepLine(icon: icon, verb: verb, detail: row.summary ?? "", code: true,
                         running: row.state == "running", failed: failed || row.state == "waiting", trailing: trailing)
            }
            .buttonStyle(.plain)
            if let ask = conversation.ask(for: row) {
                Card { ApprovalCard(ask: ask) }
            }
            if let blocked = row.blocked?.reason {
                Text(blocked)
                    .font(.footnote)
                    .foregroundStyle(Theme.approval)
                    .padding(.leading, 30)
            }
            if open, let output = row.output, !output.isEmpty {
                ScrollView(.horizontal) {
                    Text(output + (row.cut == true ? "\n…" : ""))
                        .font(.caption.monospaced())
                        .textSelection(.enabled)
                        .padding(12)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.inset, in: .rect(cornerRadius: 12))
                .padding(.bottom, 6)
            }
        }
    }

    private var failed: Bool { row.state == "failed" || row.state == "blocked" }

    private var icon: String {
        switch row.state {
        case "waiting": "hand.raised.fill"
        case "blocked": "nosign"
        default: ToolWords.icon(row.name ?? "")
        }
    }

    private var verb: String {
        if let agent = row.agent?.description, !agent.isEmpty { return agent }
        // Not "Running": it hasn't begun, and won't until you say so.
        if row.state == "waiting" { return "Waiting for you" }
        return ToolWords.verb(row.name ?? "Tool", running: row.state == "running")
    }

    /// How it went, when that's worth a word.
    private var trailing: String? {
        if failed { return row.state }
        if let steps = row.agent?.steps, steps > 0 { return steps == 1 ? "1 step" : "\(steps) steps" }
        if row.state == "done", let from = row.startedAt, let to = row.endedAt, to - from >= 5000 { return WorkFolding.time(to - from) }
        return nil
    }
}

/// Claude's multiple-choice questions: pick, or write your own, and answer.
private struct QuestionRow: View {
    let row: FeedRow
    @Environment(ConversationModel.self) private var conversation
    @State private var picked: [Int: Set<String>] = [:]
    @State private var other: [Int: String] = [:]

    private var ask: PermissionAsk? { conversation.ask(for: row) }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(Array((row.questions ?? []).enumerated()), id: \.offset) { index, question in
                    VStack(alignment: .leading, spacing: 8) {
                        if let header = question.header, !header.isEmpty { SectionLabel(text: header) }
                        Text(question.question ?? "").font(.callout.weight(.semibold))
                        ForEach(question.options ?? [], id: \.label) { option in
                            optionRow(option, index: index, multi: question.multiSelect == true,
                                      answered: chosen[question.question ?? ""])
                        }
                        if let own = ownAnswer(question) {
                            Label(own, systemImage: "checkmark.circle.fill").font(.callout).foregroundStyle(Theme.done)
                        }
                        if ask != nil {
                            TextField("Something else…", text: Binding(get: { other[index] ?? "" }, set: { other[index] = $0 }), axis: .vertical)
                                .font(.callout)
                                .padding(10)
                                .background(Theme.inset, in: .rect(cornerRadius: 10))
                        }
                    }
                }
                if row.answer != nil {
                    if chosen.isEmpty {
                        Text(row.state == "failed" ? "Not answered" : "Answered").font(.callout).foregroundStyle(Theme.muted)
                    }
                } else if let ask {
                    HStack {
                        Button("Skip") { conversation.answer(ask, allow: false) }
                            .buttonStyle(.bordered)
                        Spacer()
                        Button("Answer") { conversation.answer(ask, allow: true, answers: answers) }
                            .buttonStyle(.borderedProminent)
                            .tint(Theme.amber)
                            .disabled(answers.count < (row.questions?.count ?? 0))
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func optionRow(_ option: FeedRow.Question.Option, index: Int, multi: Bool, answered: String?) -> some View {
        let on = answered.map { Self.picks($0, option.label) } ?? (picked[index]?.contains(option.label) == true)
        Button {
            var set = picked[index] ?? []
            if multi {
                if on { set.remove(option.label) } else { set.insert(option.label) }
            } else {
                set = on ? [] : [option.label]
            }
            picked[index] = set
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: on ? (multi ? "checkmark.square.fill" : "largecircle.fill.circle") : (multi ? "square" : "circle"))
                    .foregroundStyle(!on ? Theme.muted : answered == nil ? Theme.amber : Theme.done)
                VStack(alignment: .leading, spacing: 2) {
                    Text(option.label).font(.callout)
                    if let detail = option.description, !detail.isEmpty {
                        Text(detail).font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        // Not .disabled: that would fade the answer you gave along with the rest.
        .allowsHitTesting(ask != nil)
        .opacity(answered != nil && !on ? 0.6 : 1)
    }

    /// What was answered, by question, out of what Claude Code wrote down:
    /// `… "Which seeds?"="Only herbs", "How many?"="Two". …`
    private var chosen: [String: String] {
        guard let said = row.answer else { return [:] }
        var out: [String: String] = [:]
        let questions = (row.questions ?? []).compactMap(\.question)
        for question in questions {
            guard let start = said.range(of: "\"\(question)\"=\"") else { continue }
            let rest = said[start.upperBound...]
            // Up to the next question, or the last quote.
            let next = questions.compactMap { rest.range(of: "\", \"\($0)\"=\"")?.lowerBound }.min()
            guard let end = next ?? rest.range(of: "\".")?.lowerBound ?? rest.lastIndex(of: "\"") else { continue }
            out[question] = String(rest[..<end])
        }
        return out
    }

    private static func picks(_ answer: String, _ label: String) -> Bool {
        answer == label || answer.hasPrefix(label + ", ") || answer.hasSuffix(", " + label) || answer.contains(", " + label + ", ")
    }

    /// An answer in your own words, when it isn't one of the choices.
    private func ownAnswer(_ question: FeedRow.Question) -> String? {
        guard let answer = chosen[question.question ?? ""] else { return nil }
        return (question.options ?? []).contains { Self.picks(answer, $0.label) } ? nil : answer
    }

    /// By question text; several picks comma-separated, and "something else" counts as one.
    private var answers: [String: String] {
        var out: [String: String] = [:]
        for (index, question) in (row.questions ?? []).enumerated() {
            var parts = (question.options ?? []).map(\.label).filter { picked[index]?.contains($0) == true }
            if let own = other[index]?.trimmingCharacters(in: .whitespacesAndNewlines), !own.isEmpty { parts.append(own) }
            if !parts.isEmpty { out[question.question ?? ""] = parts.joined(separator: ", ") }
        }
        return out
    }
}

private struct PlanRow: View {
    let row: FeedRow

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 8) {
                SectionLabel(text: "Plan")
                ForEach(Array((row.todos ?? []).enumerated()), id: \.offset) { _, todo in
                    Label {
                        Text(todo.content)
                            .strikethrough(todo.status == "completed", color: Theme.muted)
                            .foregroundStyle(todo.status == "completed" ? Theme.muted : Theme.text)
                    } icon: {
                        Image(systemName: todo.status == "completed" ? "checkmark.circle.fill" : todo.status == "in_progress" ? "circle.dotted" : "circle")
                            .foregroundStyle(todo.status == "completed" ? Theme.done : Theme.amber)
                    }
                    .font(.callout)
                }
            }
        }
    }
}

private struct PageRow: View {
    let row: FeedRow

    var body: some View {
        if let address = row.url, let url = URL(string: address), url.scheme == "https" {
            Link(destination: url) {
                Chip(icon: "safari", text: row.action == "read" ? "Read a page" : "Published a page", detail: url.host)
            }
        } else {
            Chip(icon: "safari", text: "A page")
        }
    }
}

private struct EndRow: View {
    let row: FeedRow

    var body: some View {
        Text(row.text ?? "")
            .font(.caption)
            .foregroundStyle(row.ok == false ? Theme.approval : Theme.muted)
            .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

private struct Chip: View {
    let icon: String
    let text: String
    var detail: String?

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: icon).foregroundStyle(Theme.amber)
            Text(text).font(.footnote.weight(.medium)).lineLimit(1)
            if let detail { Text(detail).font(.footnote).foregroundStyle(Theme.muted).lineLimit(1) }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Theme.surface, in: .capsule)
        .overlay(Capsule().strokeBorder(Theme.line))
    }
}

private struct DimLine: View {
    var icon: String?
    let text: String
    var warning = false

    var body: some View {
        HStack(spacing: 6) {
            if let icon { Image(systemName: icon) }
            Text(text).lineLimit(2)
        }
        .font(.footnote)
        .foregroundStyle(warning ? Theme.approval : Theme.muted)
        .frame(maxWidth: .infinity)
    }
}

private struct WorkingLine: View {
    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("Working…").font(.footnote).foregroundStyle(Theme.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: Background picture

/// The session's picture behind the conversation, with a veil in the page colour so words stay
/// readable, as on the web page: faint, soft or clear.
private struct BackdropBackground: View {
    let model: ConversationModel
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        ZStack {
            AmbientBackground()
            if let image = model.picture, let backdrop = model.backdrop {
                GeometryReader { box in
                    let size = image.size
                    let scale = max(box.size.width / max(size.width, 1), box.size.height / max(size.height, 1))
                    let drawn = CGSize(width: size.width * scale, height: size.height * scale)
                    let x = (backdrop.position?.x ?? 50) / 100
                    let y = (backdrop.position?.y ?? 50) / 100
                    Image(uiImage: image)
                        .resizable()
                        .frame(width: drawn.width, height: drawn.height)
                        .position(x: (box.size.width - drawn.width) * x + drawn.width / 2,
                                  y: (box.size.height - drawn.height) * y + drawn.height / 2)
                        .blur(radius: look(backdrop).blur)
                        .saturation(look(backdrop).saturation)
                }
                .ignoresSafeArea()
                Theme.background.opacity(look(backdrop).veil).ignoresSafeArea()
            }
        }
        // Fades in when it had to be fetched; there from the first frame when it was here before.
        .animation(.easeOut(duration: 0.25), value: model.picture)
        .task(id: model.backdrop?.file) { await model.loadPicture() }
    }

    /// The web page's phone values (web/src/backdrop.css): one even veil.
    private func look(_ backdrop: Backdrop) -> (veil: Double, blur: CGFloat, saturation: Double) {
        let dark = scheme == .dark
        switch backdrop.strength {
        case "faint": return (dark ? 0.90 : 0.91, 6, 0.8)
        case "clear": return (dark ? 0.66 : 0.72, 0, 1)
        default: return (dark ? 0.80 : 0.83, 2, 0.9)
        }
    }
}
