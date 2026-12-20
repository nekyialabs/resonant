import SwiftUI

enum HomePage: String, CaseIterable, Identifiable {
    case home = "Home", command = "Command", keep = "Keep"
    var id: String { rawValue }
}

/// Home, with Command and Keep inside it as tabs, like the web page.
struct HomeView: View {
    // `-homePage Command` when launched picks the page (the screenshot script uses it).
    @State private var page = HomePage(rawValue: UserDefaults.standard.string(forKey: "homePage") ?? "") ?? .home

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 12) {
                    switch page {
                    case .home: HomePageView()
                    case .command: CommandPageView()
                    case .keep: KeepPageView()
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            .background(AmbientBackground())
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Picker("Page", selection: $page) {
                        ForEach(HomePage.allCases) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 280)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
        }
    }
}

private struct HomePageView: View {
    var body: some View {
        VStack(spacing: 12) {
            VStack(spacing: 14) {
                Circle()
                    .fill(RadialGradient(colors: [Color(red: 0.99, green: 0.89, blue: 0.71), Color(red: 0.89, green: 0.66, blue: 0.35), Color(red: 0.65, green: 0.42, blue: 0.17)],
                                         center: UnitPoint(x: 0.38, y: 0.34), startRadius: 2, endRadius: 70))
                    .frame(width: 96, height: 96)
                    .shadow(color: Color(red: 0.89, green: 0.66, blue: 0.35).opacity(0.45), radius: 30)
                    .padding(.top, 24)
                Text("Morning. The beds plan is done; I left the watering timer running its tests.")
                    .font(Theme.serif(16).italic())
                    .multilineTextAlignment(.center)
                Text("the hearth · since 08:40")
                    .font(.caption.monospaced())
                    .foregroundStyle(Theme.muted)
                    .padding(.bottom, 16)
            }
            .padding(.horizontal, 22)
            .frame(maxWidth: .infinity)
            .glassEffect(.regular.tint(Color(red: 0.35, green: 0.22, blue: 0.10).opacity(0.35)), in: .rect(cornerRadius: 28))

            HStack(spacing: 10) {
                GlassCard {
                    VStack(alignment: .leading, spacing: 4) {
                        SectionLabel(text: "Needs you", color: Theme.approval)
                        Text("2").font(.largeTitle.weight(.semibold)).foregroundStyle(Theme.approval)
                        Text("Open Command ›").font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
                GlassCard {
                    VStack(alignment: .leading, spacing: 4) {
                        SectionLabel(text: "Countdown")
                        Text("12 days").font(.title.weight(.semibold))
                        Text("Seed swap").font(.footnote).foregroundStyle(Theme.muted)
                    }
                }
            }

            GlassCard {
                VStack(alignment: .leading, spacing: 6) {
                    SectionLabel(text: Sample.agent)
                    Text("Quiet and pleased. Bed C is going to look good with the squash along the path.")
                        .font(Theme.serif(16))
                }
            }
        }
    }
}

private struct CommandPageView: View {
    var body: some View {
        VStack(spacing: 10) {
            SectionLabel(text: "Needs you · 2", color: Theme.approval).padding(.top, 8)
            GlassCard {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Run a command in \u{201C}Watering timer\u{201D}").font(.headline)
                    Text("npm test -- schedule")
                        .font(.footnote.monospaced())
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .glassEffect(.regular, in: .rect(cornerRadius: 8))
                    Text("studio-pc · waiting 4 min").font(.footnote).foregroundStyle(Theme.muted)
                    HStack {
                        Button("Deny") {}.buttonStyle(.glass)
                        Button("Allow") {}.buttonStyle(.glassProminent).tint(Theme.amber)
                    }
                }
            }
            GlassCard {
                VStack(alignment: .leading, spacing: 8) {
                    Text("github needs you to sign in again").font(.headline)
                    Text("MCP server · cloud-box").font(.footnote).foregroundStyle(Theme.muted)
                    Button("Open sign-in") {}.buttonStyle(.glass)
                }
            }
            SectionLabel(text: "Happening now · 1").padding(.top, 8)
            GlassCard {
                HStack {
                    Circle().fill(Theme.amber).frame(width: 8, height: 8)
                    VStack(alignment: .leading) {
                        Text("Watering timer")
                        Text("Editing schedule.ts · 1 queued").font(.footnote).foregroundStyle(Theme.muted)
                    }
                    Spacer()
                    Text("4 min").font(.footnote).foregroundStyle(Theme.muted)
                }
            }
        }
    }
}

private struct KeepPageView: View {
    private let care: [(String, String, String)] = [
        ("Meals", "2", "13:10"), ("Water", "4", "12:40"), ("Sleep", "7 h", "08:05"),
        ("Shower", "1", "09:30"), ("Movement", "\u{2014}", "Not yet"), ("Medication", "1", "09:02"),
    ]
    @State private var mood = 4

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Ledger").font(Theme.serif(30)).padding(.top, 8).padding(.horizontal, 4)
            Text("Today").font(.subheadline).foregroundStyle(Theme.muted).padding(.horizontal, 4)
            GlassCard {
                VStack(alignment: .leading, spacing: 12) {
                    SectionLabel(text: "Care today")
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                        ForEach(care, id: \.0) { item in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.0).font(.caption).foregroundStyle(Theme.muted)
                                Text(item.1).font(.title2.weight(.semibold))
                                Text(item.2).font(.caption2).foregroundStyle(Theme.muted)
                            }
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .glassEffect(.regular, in: .rect(cornerRadius: 16))
                        }
                    }
                    HStack {
                        Text("Mood")
                        Spacer()
                        ForEach(1...5, id: \.self) { n in
                            Button("\(n)") { mood = n }
                                .font(.subheadline)
                                .frame(width: 34, height: 34)
                                .foregroundStyle(n == mood ? Theme.lavender : Theme.muted)
                                .glassEffect(n == mood ? .regular.tint(Theme.lavender.opacity(0.25)).interactive() : .regular.interactive(), in: .circle)
                        }
                    }
                }
            }
        }
    }
}
