import SwiftUI

/// The Keep's Ledger for today, as on the web page: a greeting, the agent's slips, the care ribbon
/// to log with a tap, what's still open, the day's pages and the week's question. Keep is off on a
/// machine until it's turned on there, so then the page says so and nothing else.
struct KeepPageView: View {
    let model: HomeModel
    @Environment(AppModel.self) private var app
    @State private var sheet: CareSheetKind?

    private var machineName: String {
        app.machines.first { $0.id == model.machine }?.name ?? "this machine"
    }

    var body: some View {
        VStack(spacing: 12) {
            if let day = model.ledger {
                Ledger(model: model, day: day, sheet: $sheet)
            } else if let note = model.keepNote {
                let off = note.hasPrefix("Keep is off")
                VStack(spacing: 10) {
                    Image(systemName: off ? "house" : "wifi.exclamationmark").font(.largeTitle).foregroundStyle(Theme.muted)
                    Text(off ? "Keep is off on \(machineName)." : "Keep couldn't open.").font(Theme.serif(22))
                    Text(off ? "Turn it on in Settings › Keep on that machine. It stays on that machine only." : note)
                        .font(.callout).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                }
                .padding(.top, 70)
                .frame(maxWidth: .infinity)
            } else if model.error == nil {
                ProgressView().padding(.top, 80)
            }
        }
        .sheet(item: $sheet) { kind in
            CareSheet(model: model, kind: kind.kind)
        }
    }
}

struct CareSheetKind: Identifiable {
    let kind: Keep.Kind
    var id: String { kind.kind }
}

private struct Ledger: View {
    let model: HomeModel
    let day: LedgerDay
    @Binding var sheet: CareSheetKind?

    private var greeting: String {
        let hour = Calendar.current.component(.hour, from: Date())
        return hour < 12 ? "Good morning." : hour < 18 ? "Good afternoon." : "Good evening."
    }

    /// One plain sentence about the day. Never a score.
    private var plainLine: String {
        let open = day.routines.filter { ["pending", "later"].contains($0.status?.state ?? "pending") }.count
            + day.doors.filter { $0.tick == nil }.count
        if day.routines.isEmpty && day.doors.isEmpty { return "Nothing set for today." }
        return open == 0 ? "Nothing left open." : open == 1 ? "One thing still open." : "\(open) things still open."
    }

    var body: some View {
        VStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(greeting).font(Theme.serif(28))
                Text(plainLine).font(.callout).foregroundStyle(Theme.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 12)
            .padding(.horizontal, 4)

            if let strip = day.strip, !strip.slips.isEmpty || strip.want?.agent != nil || strip.want?.you != nil {
                StripCard(model: model, strip: strip)
            }

            CareRibbon(day: day) { sheet = CareSheetKind(kind: $0) }

            if !day.routines.isEmpty || !day.doors.isEmpty {
                SectionLabel(text: "Still open").padding(.top, 6)
                Card {
                    VStack(spacing: 0) {
                        ForEach(day.routines) { routine in
                            TickRow(label: routine.label, detail: detail(routine), done: routine.status?.state == "done",
                                    faded: routine.status?.state == "skipped" || routine.status?.state == "missed") {
                                Task { await model.tick(routine) }
                            }
                        }
                        ForEach(day.doors) { door in
                            TickRow(label: door.label, detail: door.tick?.time.map { "Done \($0)" }, done: door.tick != nil, faded: false) {
                                Task { await model.tick(door) }
                            }
                        }
                    }
                }
            }

            if let pairs = day.pairs {
                SectionLabel(text: "Today's pages").padding(.top, 6)
                Card {
                    VStack(alignment: .leading, spacing: 14) {
                        WordPair(model: model, kind: "win", title: "A win", pair: pairs.win)
                        Divider().overlay(Theme.line)
                        WordPair(model: model, kind: "true", title: "One true thing", pair: pairs.truth)
                    }
                }
            }

            if let week = day.weekly, let question = week.question {
                SectionLabel(text: "This week").padding(.top, 6)
                WeekCard(model: model, week: week, question: question.question)
            }

            RestCard(day: day, agentName: model.agentName)
        }
    }

    private func detail(_ routine: KeepRoutine) -> String? {
        switch routine.status?.state {
        case "done": return routine.status?.time.map { "Done \($0)" } ?? "Done"
        case "skipped": return "Skipped"
        case "missed": return "Missed"
        case "later": return routine.status?.until.map { "Later, by \($0)" } ?? (routine.from.map { "From \($0)" })
        default:
            if let from = routine.from, let to = routine.to { return "\(from)–\(to)" }
            return nil
        }
    }
}

/// The agent's slips for you today, and what each of you wants.
private struct StripCard: View {
    let model: HomeModel
    let strip: LedgerDay.Strip

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(strip.slips) { slip in
                    HStack(alignment: .top, spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            if let time = slip.time {
                                Text("\(model.agentName) · \(time)").font(.caption.weight(.semibold)).foregroundStyle(Theme.amber)
                            }
                            Text(slip.text).font(Theme.serif(16))
                        }
                        Spacer(minLength: 0)
                        Button {
                            Task { await model.heart(slip) }
                        } label: {
                            Image(systemName: slip.heart == nil ? "heart" : "heart.fill")
                                .foregroundStyle(slip.heart == nil ? Theme.muted : Theme.approval)
                                .frame(width: 32, height: 32)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(slip.heart == nil ? "Heart it" : "Take the heart off")
                    }
                }
                if let want = strip.want, want.agent != nil || want.you != nil {
                    if !strip.slips.isEmpty { Divider().overlay(Theme.line) }
                    if let theirs = want.agent {
                        Text("\(model.agentName) wants: ").foregroundStyle(Theme.muted) + Text(theirs.text)
                    }
                    if let yours = want.you {
                        Text("You want: ").foregroundStyle(Theme.muted) + Text(yours.text)
                    }
                }
            }
            .font(.callout)
        }
    }
}

/// Every kind of care, with today's count; a tap opens it to log or look back.
private struct CareRibbon: View {
    let day: LedgerDay
    let open: (Keep.Kind) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Keep.countKinds + Keep.scaleKinds, id: \.kind) { kind in
                    Button { open(kind) } label: {
                        VStack(spacing: 6) {
                            Image(systemName: kind.icon).font(.title3)
                                .foregroundStyle(amount(kind) == nil ? Theme.muted : Theme.amber)
                            Text(amount(kind) ?? "–").font(.callout.weight(.semibold)).monospacedDigit()
                            Text(kind.label).font(.caption2).foregroundStyle(Theme.muted)
                        }
                        .frame(width: 74, height: 86)
                        .background(Theme.surface, in: .rect(cornerRadius: 16))
                        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Theme.line))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(kind.label), \(amount(kind) ?? "nothing yet")")
                }
            }
            .padding(.horizontal, 16)
        }
        .padding(.horizontal, -16)
    }

    private func amount(_ kind: Keep.Kind) -> String? {
        let entries = day.care.filter { $0.kind == kind.kind }
        guard let last = entries.last else { return nil }
        if Keep.scaleKinds.contains(kind) { return last.value.map { "\(Int($0))/5" } ?? "✓" }
        if kind.kind == "sleep" { return last.value.map { "\(Self.hours($0)) h" } ?? "✓" }
        return "\(entries.count)"
    }

    static func hours(_ value: Double) -> String {
        value == value.rounded() ? "\(Int(value))" : String(format: "%.1f", value)
    }
}

/// Log one kind of care: one tap for a meal or a glass of water, hours for sleep, 1 to 5 for a
/// feeling; and today's entries below, each removable.
private struct CareSheet: View {
    let model: HomeModel
    let kind: Keep.Kind
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var hours = 7.5

    private var entries: [CareEntry] { model.ledger?.care.filter { $0.kind == kind.kind } ?? [] }
    private var scale: Bool { Keep.scaleKinds.contains(kind) }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("A note, if you like", text: $note)
                    if scale {
                        HStack(spacing: 8) {
                            ForEach(1 ... 5, id: \.self) { n in
                                Button("\(n)") { log(Double(n)) }
                                    .buttonStyle(.bordered)
                                    .frame(maxWidth: .infinity)
                            }
                        }
                    } else if kind.kind == "sleep" {
                        Stepper("\(CareRibbon.hours(hours)) hours", value: $hours, in: 0 ... 16, step: 0.5)
                        Button("Log sleep") { log(hours) }
                    } else {
                        Button("Log one now") { log(nil) }
                    }
                }
                Section("Today") {
                    if entries.isEmpty {
                        Text("Nothing yet.").foregroundStyle(Theme.muted)
                    }
                    ForEach(entries) { entry in
                        HStack {
                            Text(entry.time).monospacedDigit().foregroundStyle(Theme.muted)
                            if let value = entry.value, scale || kind.kind == "sleep" {
                                Text(scale ? "\(Int(value))/5" : "\(CareRibbon.hours(value)) h")
                            }
                            if let note = entry.note { Text(note) }
                            Spacer()
                            if entry.by?.kind == "claude" {
                                Text("by \(model.agentName)").font(.caption).foregroundStyle(Theme.muted)
                            }
                        }
                        .swipeActions {
                            Button("Remove", role: .destructive) { Task { await model.removeCare(entry) } }
                        }
                    }
                }
            }
            .tint(Theme.amber)
            .navigationTitle("\(kind.label), today")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func log(_ value: Double?) {
        let words = note.trimmingCharacters(in: .whitespacesAndNewlines)
        note = ""
        Task { await model.logCare(kind.kind, value: value, note: words) }
    }
}

private struct TickRow: View {
    let label: String
    let detail: String?
    let done: Bool
    let faded: Bool
    let tick: () -> Void

    var body: some View {
        Button(action: tick) {
            HStack(spacing: 12) {
                Image(systemName: done ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(done ? Theme.done : Theme.muted)
                VStack(alignment: .leading, spacing: 1) {
                    Text(label).strikethrough(done, color: Theme.muted)
                    if let detail { Text(detail).font(.caption).foregroundStyle(Theme.muted) }
                }
                Spacer()
            }
            .padding(.vertical, 8)
            .opacity(faded ? 0.55 : 1)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(done ? "Done" : "Open")
    }
}

/// A win or one true thing: yours (write it here) and the agent's.
private struct WordPair: View {
    let model: HomeModel
    let kind: String
    let title: String
    let pair: LedgerDay.Pairs.Both
    @State private var text = ""
    @State private var editing = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(Theme.muted)
            if editing || pair.you == nil {
                HStack {
                    TextField("Yours", text: $text)
                        .focused($focused)
                        .submitLabel(.done)
                        .onSubmit(save)
                    if !text.trimmingCharacters(in: .whitespaces).isEmpty {
                        Button("Keep", action: save).buttonStyle(.bordered)
                    }
                }
                .padding(10)
                .background(Theme.inset, in: .rect(cornerRadius: 12))
            } else if let yours = pair.you {
                Button {
                    text = yours.text
                    editing = true
                    focused = true
                } label: {
                    (Text("You  ").foregroundStyle(Theme.lavender).font(.caption.weight(.semibold)) + Text(yours.text).font(Theme.serif(16)))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
            }
            if let theirs = pair.agent {
                Text("\(model.agentName)  ").foregroundStyle(Theme.amber).font(.caption.weight(.semibold)) + Text(theirs.text).font(Theme.serif(16))
            }
        }
    }

    private func save() {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        editing = false
        focused = false
        Task { await model.writeWord(kind, words) }
    }
}

/// The week's question. Each answer stays sealed until both of you have answered.
private struct WeekCard: View {
    let model: HomeModel
    let week: WeekView
    let question: String
    @State private var text = ""

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 10) {
                Text(question).font(Theme.serif(18))
                if let yours = week.you?.text {
                    Text("You  ").foregroundStyle(Theme.lavender).font(.caption.weight(.semibold)) + Text(yours).font(Theme.serif(16))
                } else if week.open != false {
                    TextField("Your answer", text: $text, axis: .vertical)
                        .lineLimit(2 ... 6)
                        .padding(10)
                        .background(Theme.inset, in: .rect(cornerRadius: 12))
                    if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Button("Seal my answer") {
                            let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
                            text = ""
                            Task { await model.answerWeek(words) }
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(Theme.amber)
                    }
                }
                if week.agent?.sealed == true {
                    Label("\(model.agentName) has answered. It opens when you both have.", systemImage: "envelope")
                        .font(.footnote).foregroundStyle(Theme.muted)
                } else if let theirs = week.agent?.text {
                    Text("\(model.agentName)  ").foregroundStyle(Theme.amber).font(.caption.weight(.semibold)) + Text(theirs).font(Theme.serif(16))
                }
            }
        }
    }
}

/// The rest of the Ledger, in a line each: the tally, your rules, the cycle and the pets.
private struct RestCard: View {
    let day: LedgerDay
    let agentName: String

    private var lines: [(icon: String, text: String)] {
        var out: [(icon: String, text: String)] = []
        if let open = day.tally?.open, !open.isEmpty {
            let yours = open.filter { $0.owes == "you" }.count
            out.append(("scalemass", "Tally: \(open.count) open" + (yours > 0 ? ", \(yours) from you" : ", all from \(agentName)")))
        }
        if !day.rules.isEmpty { out.append(("list.bullet", day.rules.count == 1 ? "One rule: \(day.rules[0].text)" : "\(day.rules.count) rules kept")) }
        if let cycleDay = day.cycle?.cycleDay {
            out.append(("circle.dashed", "Cycle day \(cycleDay)" + (day.cycle?.next?.around.map { ", next around \($0)" } ?? "")))
        }
        if !day.pets.isEmpty { out.append(("pawprint", day.pets.map(\.name).joined(separator: ", "))) }
        return out
    }

    var body: some View {
        let lines = self.lines
        if !lines.isEmpty {
            SectionLabel(text: "The rest of the Ledger").padding(.top, 6)
            Card {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(lines.indices, id: \.self) { index in
                        Label(lines[index].text, systemImage: lines[index].icon).font(.callout)
                    }
                }
            }
        }
    }
}
