import SwiftUI

// What a conversation asks of you, drawn in the reading (solid cards, no glass): Claude asking to
// use a tool, an MCP server asking for a form or a sign-in, and your own messages on their way.

/// Allow or deny one tool call. Under the call's own row, or on its own when there's no row.
struct ApprovalCard: View {
    let ask: PermissionAsk
    var standalone = false
    @Environment(ConversationModel.self) private var conversation

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(heading, systemImage: "hand.raised.fill")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.approval)
            if let agent = ask.agent?.description {
                Text("Asked by an agent: \(agent)").font(.footnote).foregroundStyle(Theme.muted)
            }
            if let detail = ask.description ?? ask.reason, !detail.isEmpty {
                Text(detail).font(.callout)
            }
            HStack(spacing: 10) {
                Button("Deny") { conversation.answer(ask, allow: false) }
                    .buttonStyle(.bordered)
                Spacer()
                if let always = ask.always, !always.scopes.isEmpty {
                    Menu("Always…") {
                        Section(always.what.joined(separator: ", ")) {
                            ForEach(always.scopes, id: \.self) { scope in
                                Button(Self.scopeName(scope)) { conversation.answer(ask, allow: true, always: scope) }
                            }
                        }
                    }
                    .buttonStyle(.bordered)
                }
                Button(ask.toolName == "ExitPlanMode" ? "Approve plan" : "Allow") {
                    // Approving a plan also leaves plan mode, as on the web page.
                    conversation.answer(ask, allow: true, mode: ask.toolName == "ExitPlanMode" ? "acceptEdits" : nil)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.amber)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var heading: String {
        if let title = ask.title, !title.isEmpty { return title }
        if standalone, let tool = ask.toolName { return "\(tool) needs your yes" }
        return "Needs your yes"
    }

    static func scopeName(_ scope: String) -> String {
        switch scope {
        case "session": return "In this session"
        case "project": return "In this project"
        case "user": return "In every project"
        default: return scope
        }
    }
}

/// An MCP server asks something: a short form, or a page to open.
struct ElicitationCard: View {
    let ask: ElicitationAsk
    @Environment(ConversationModel.self) private var conversation
    @Environment(\.openURL) private var openURL
    @State private var values: [String: String] = [:]
    @State private var flags: [String: Bool] = [:]
    @State private var opened = false

    private struct Entry {
        let key: String
        let field: ElicitationAsk.FormSchema.Field
    }

    private var fields: [Entry] {
        let required = Set(ask.schema?.required ?? [])
        // Required ones first; JSON objects don't keep their order once read.
        return (ask.schema?.properties ?? [:]).sorted { a, b in
            let ra = required.contains(a.key), rb = required.contains(b.key)
            return ra != rb ? ra : a.key < b.key
        }.map { Entry(key: $0.key, field: $0.value) }
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                Label(ask.title ?? ask.server, systemImage: "puzzlepiece.extension")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.approval)
                Text(ask.message).font(.callout)
                if ask.mode == "url" {
                    if let address = ask.url, let url = URL(string: address), url.scheme == "https" {
                        Button("Open \(url.host ?? "the page")", systemImage: "safari") {
                            opened = true
                            openURL(url)
                        }
                        .buttonStyle(.bordered)
                    }
                } else {
                    ForEach(fields, id: \.key) { entry in
                        fieldView(entry.key, entry.field)
                    }
                }
                HStack {
                    Button("Decline") { conversation.answer(ask, action: "decline") }
                        .buttonStyle(.bordered)
                    Spacer()
                    Button(ask.mode == "url" ? (opened ? "I've finished" : "Done") : "Send") {
                        conversation.answer(ask, action: "accept", content: ask.mode == "url" ? nil : content)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.amber)
                    .disabled(ask.mode != "url" && missing)
                }
            }
        }
    }

    @ViewBuilder
    private func fieldView(_ key: String, _ field: ElicitationAsk.FormSchema.Field) -> some View {
        let label = field.title ?? key
        VStack(alignment: .leading, spacing: 4) {
            if field.type == "boolean" {
                Toggle(label, isOn: Binding(get: { flags[key] ?? false }, set: { flags[key] = $0 }))
                    .tint(Theme.amber)
            } else if let choices = field.choices, !choices.isEmpty {
                Picker(label, selection: Binding(get: { values[key] ?? "" }, set: { values[key] = $0 })) {
                    Text("Choose").tag("")
                    ForEach(Array(choices.enumerated()), id: \.offset) { index, choice in
                        Text(field.choiceNames?[safe: index] ?? choice).tag(choice)
                    }
                }
                .pickerStyle(.menu)
            } else {
                Text(label).font(.footnote.weight(.medium)).foregroundStyle(Theme.muted)
                TextField(label, text: Binding(get: { values[key] ?? "" }, set: { values[key] = $0 }))
                    .keyboardType(field.type == "number" || field.type == "integer" ? .decimalPad : field.format == "email" ? .emailAddress : .default)
                    .textInputAutocapitalization(field.format == "email" || field.format == "uri" ? .never : .sentences)
                    .padding(10)
                    .background(Theme.inset, in: .rect(cornerRadius: 10))
            }
            if let help = field.description, !help.isEmpty {
                Text(help).font(.caption).foregroundStyle(Theme.muted)
            }
        }
    }

    private var missing: Bool {
        (ask.schema?.required ?? []).contains { key in
            let field = ask.schema?.properties?[key]
            return field?.type != "boolean" && (values[key] ?? "").trimmingCharacters(in: .whitespaces).isEmpty
        }
    }

    private var content: [String: Any] {
        var out: [String: Any] = [:]
        for entry in fields {
            let key = entry.key, field = entry.field
            if field.type == "boolean" {
                out[key] = flags[key] ?? false
            } else if let text = values[key]?.trimmingCharacters(in: .whitespaces), !text.isEmpty {
                if field.type == "integer", let number = Int(text) { out[key] = number }
                else if field.type == "number", let number = Double(text.replacingOccurrences(of: ",", with: ".")) { out[key] = number }
                else { out[key] = text }
            }
        }
        return out
    }
}

/// Your message on its way. It looks just as it will once it's in the conversation, so nothing
/// flashes when it gets there; "Sending…" (or "Listening…" for a voice note) shows only when that
/// takes a moment, or why it didn't go.
struct OutgoingRow: View {
    let item: ConversationModel.Outgoing
    @Environment(ConversationModel.self) private var conversation
    @State private var late = false

    var body: some View {
        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 8) {
                ForEach(item.attachments.filter { $0.kind == "image" }) { file in
                    if let image = Pictures.inline("data:\(file.mediaType);base64,\(file.data)", key: file.id.uuidString) {
                        MessagePicture(image: image)
                    }
                }
                if !item.text.isEmpty { MessageBubble(text: item.text) }
                if let error = item.error {
                    Text(error).font(.footnote).foregroundStyle(Theme.approval).multilineTextAlignment(.trailing)
                    Button("Back to the box") { conversation.takeBack(item) }
                        .font(.footnote)
                        .tint(Theme.amber)
                } else if late {
                    HStack(spacing: 6) {
                        ProgressView().controlSize(.mini)
                        Text(item.hearing ? "Listening to your voice note…" : item.files > 0 ? "Sending \(item.files == 1 ? "1 file" : "\(item.files) files")…" : "Sending…")
                    }
                    .font(.caption)
                    .foregroundStyle(Theme.muted)
                }
            }
        }
        .padding(.vertical, 6)
        .task {
            // Nothing else to see for a voice note or a file: say so at once.
            if !item.text.isEmpty || item.attachments.contains(where: { $0.kind == "image" }) {
                try? await Task.sleep(for: .seconds(1.5))
            }
            if !Task.isCancelled { late = true }
        }
    }
}

/// A message sent while Claude works that it hasn't taken in yet.
struct QueuedRow: View {
    let item: QueuedMessage
    @Environment(ConversationModel.self) private var conversation

    var body: some View {
        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 6) {
                Text(item.text.isEmpty ? "\(item.files ?? 0) files" : item.text)
                    .font(.callout)
                    .lineSpacing(4.5)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Theme.bubble, in: .rect(cornerRadius: 20))
                    .overlay(RoundedRectangle(cornerRadius: 20).strokeBorder(Theme.line, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
                HStack(spacing: 10) {
                    Text(item.when == "queue" ? "Sends after this turn" : "Goes in at the next step")
                        .foregroundStyle(Theme.muted)
                    if item.when == "queue" {
                        Button("Take back") { conversation.unqueue(item) }.tint(Theme.amber)
                    }
                }
                .font(.caption)
            }
        }
    }
}

extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
