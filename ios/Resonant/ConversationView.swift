import SwiftUI

/// A conversation, read live: the rows the server's message feed hands over, drawn as they come,
/// over the session's background picture when it has one.
struct ConversationView: View {
    let ref: SessionRef
    @Environment(AppModel.self) private var app
    @State private var model: ConversationModel?
    @State private var details = false

    var body: some View {
        ZStack {
            if let model {
                Conversation(model: model)
                    .environment(model)
            } else {
                AmbientBackground()
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Details", systemImage: "info.circle") { details = true }
                    .disabled(model == nil)
            }
        }
        .sheet(isPresented: $details) {
            if let model {
                DetailsSheet(model: model).environment(model)
            }
        }
        .task {
            let conversation = model ?? ConversationModel(ref: ref, app: app)
            model = conversation
            await conversation.start()
            if UserDefaults.standard.string(forKey: "sheet") == "details" { details = true }
        }
        .onDisappear { model?.leave() }
    }

    /// The title as the list has it now (renamed in details, say).
    private var title: String {
        let now = app.sessions[ref.machine]?.first { $0.sessionId == ref.sessionId }?.title ?? ref.title
        return now.isEmpty ? "Untitled" : now
    }
}

private struct Conversation: View {
    let model: ConversationModel

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
                if let since = model.offlineSince {
                    OfflineNote(since: since)
                }
                if model.more {
                    Button {
                        Task { await model.loadEarlier() }
                    } label: {
                        if model.loadingEarlier { ProgressView() } else { Text("Show earlier") }
                    }
                    .buttonStyle(.bordered)
                    .tint(Theme.amber)
                    .frame(maxWidth: .infinity)
                }
                ForEach(model.rows) { row in
                    RowView(row: row)
                        .id(row.id)
                }
                if !model.draft.isEmpty {
                    AgentText(text: model.draft)
                }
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
                if model.working && model.draft.isEmpty && model.permissions.isEmpty {
                    WorkingLine()
                }
                if let notice = model.notice {
                    DimLine(icon: "exclamationmark.triangle", text: notice, warning: true)
                }
                if let error = model.error {
                    ContentUnavailableView("Couldn't open it", systemImage: "wifi.exclamationmark", description: Text(error))
                } else if model.rows.isEmpty && model.loading {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
        .defaultScrollAnchor(.bottom)
        .refreshable { await model.load() }
        .background(BackdropBackground(model: model))
        // The keyboard follows a pull down on the conversation and goes with it; bouncing always,
        // so a short conversation can be pulled too. A tap on the reading puts it away as well.
        .scrollBounceBehavior(.always, axes: .vertical)
        .scrollDismissesKeyboard(.interactively)
        .simultaneousGesture(TapGesture().onEnded { UIApplication.shared.hideKeyboard() })
        .safeAreaInset(edge: .bottom) {
            Composer(model: model)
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
                ForEach(Array((row.pictures ?? []).enumerated()), id: \.offset) { _, picture in
                    if let image = Self.image(picture) {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFit()
                            .frame(maxWidth: 220, maxHeight: 260)
                            .clipShape(.rect(cornerRadius: 16))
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
                }
                if let text = row.text, !text.isEmpty {
                    Text(text)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Theme.bubble, in: .rect(cornerRadius: 20))
                }
                ForEach(row.files ?? [], id: \.self) { name in
                    Chip(icon: "paperclip", text: name)
                }
            }
        }
        .textSelection(.enabled)
    }

    static func image(_ dataURL: String) -> UIImage? {
        guard let comma = dataURL.firstIndex(of: ","), let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])) else { return nil }
        return UIImage(data: data)
    }
}

/// What Claude said, in the reading face. Markdown's inline parts (bold, code, links) show;
/// headings and lists read as their plain lines for now.
private struct AgentText: View {
    let text: String
    var model: String?

    var body: some View {
        Text(Self.markdown(text))
            .font(Theme.serif(17))
            .lineSpacing(3)
            .foregroundStyle(Theme.text)
            .tint(Theme.amber)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    static func markdown(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }
}

private struct ThinkingRow: View {
    let row: FeedRow
    @State private var open = false

    var body: some View {
        Button {
            withAnimation(.snappy) { open.toggle() }
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                Label(open ? "Thinking" : "Thinking · \(row.line ?? "")", systemImage: "brain")
                    .lineLimit(open ? nil : 1)
                if open, let text = row.text {
                    Text(text).font(.callout.italic())
                }
            }
            .font(.footnote)
            .foregroundStyle(Theme.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(.plain)
    }
}

/// A tool call, folded to one line; a tap shows its output. When Claude asks to use it, the
/// question sits right under it.
private struct ToolRow: View {
    let row: FeedRow
    @Environment(ConversationModel.self) private var conversation
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 10) {
                    stateIcon.frame(width: 18)
                    Text(row.agent?.description ?? row.name ?? "Tool")
                        .font(.footnote.weight(.semibold))
                    Text(row.summary ?? "")
                        .font(.footnote.monospaced())
                        .lineLimit(1)
                        .foregroundStyle(Theme.muted)
                    Spacer(minLength: 0)
                    if let steps = row.agent?.steps, steps > 0 {
                        Text("\(steps) steps").font(.caption).foregroundStyle(Theme.muted)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if let ask = conversation.ask(for: row) {
                Card { ApprovalCard(ask: ask) }
            }
            if let blocked = row.blocked?.reason {
                Text(blocked).font(.footnote).foregroundStyle(Theme.approval)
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
            }
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder private var stateIcon: some View {
        switch row.state {
        case "running": ProgressView().controlSize(.mini)
        case "waiting": Image(systemName: "hand.raised.fill").foregroundStyle(Theme.approval)
        case "failed": Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.approval)
        case "blocked": Image(systemName: "nosign").foregroundStyle(Theme.approval)
        default: Image(systemName: "checkmark").foregroundStyle(Theme.muted)
        }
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
                            optionRow(option, index: index, multi: question.multiSelect == true)
                        }
                        if ask != nil {
                            TextField("Something else…", text: Binding(get: { other[index] ?? "" }, set: { other[index] = $0 }), axis: .vertical)
                                .font(.callout)
                                .padding(10)
                                .background(Theme.inset, in: .rect(cornerRadius: 10))
                        }
                    }
                }
                if let answer = row.answer {
                    Label(answer, systemImage: "checkmark.circle.fill").font(.callout).foregroundStyle(Theme.done)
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
    private func optionRow(_ option: FeedRow.Question.Option, index: Int, multi: Bool) -> some View {
        let on = picked[index]?.contains(option.label) == true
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
                    .foregroundStyle(on ? Theme.amber : Theme.muted)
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
        .disabled(ask == nil)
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
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            AmbientBackground()
            if let image, let backdrop = model.backdrop {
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
        .task(id: model.backdrop?.file) {
            image = await model.backdropImage()
        }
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

extension UIApplication {
    /// Puts the keyboard away, whichever field has it.
    func hideKeyboard() {
        sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}
