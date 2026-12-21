import Foundation

/// A routine's times in words, as the web page's Routines says them (components/Routines.tsx).
extension Wire.Schedule {
    private static let dayNames = ["sun": "Sun", "mon": "Mon", "tue": "Tue", "wed": "Wed", "thu": "Thu", "fri": "Fri", "sat": "Sat"]
    private static let cronDays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

    var words: String {
        switch kind {
        case "cron": return Self.cronWords(cron ?? "")
        case "once": return at.flatMap(Say.date).map { "Once, \(Say.when($0))" } ?? "Once"
        case "when":
            let parts = (conditions ?? []).map(Self.conditionWords)
            let text = parts.joined(separator: ", ")
            guard let first = text.first else { return "When something happens" }
            return first.uppercased() + text.dropFirst()
        default: return ""
        }
    }

    private static func conditionWords(_ condition: Condition) -> String {
        let span = Say.span(minutes: condition.minutes ?? 0)
        switch condition.type {
        case "away": return "when you've been away \(span)"
        case "back": return "when you come back after \(span) away"
        case "time":
            let after = condition.after ?? ""
            return condition.before.map { "between \(after) and \($0)" } ?? "after \(after)"
        case "days": return "on " + (condition.days ?? []).map { dayNames[$0] ?? $0 }.joined(separator: ", ")
        default: return condition.type
        }
    }

    /// The plain ones in words ("Weekdays at 08:00"); anything else as it's written.
    static func cronWords(_ cron: String) -> String {
        let parts = cron.split(separator: " ").map(String.init)
        guard parts.count == 5, parts[2] == "*", parts[3] == "*", let minute = Int(parts[0]) else { return "Cron: \(cron)" }
        if parts[4] == "*", minute == 0 {
            if parts[1] == "*" { return "Every hour" }
            if parts[1].hasPrefix("*/"), let every = Int(parts[1].dropFirst(2)) { return every == 1 ? "Every hour" : "Every \(every) hours" }
        }
        guard let hour = Int(parts[1]) else { return "Cron: \(cron)" }
        // As the iPhone writes times, like the "Next" line under it.
        let time = Calendar.current.date(bySettingHour: hour, minute: minute, second: 0, of: Date())?.formatted(date: .omitted, time: .shortened) ?? "\(hour):\(minute)"
        if parts[4] == "*" { return "Every day at \(time)" }
        if parts[4] == "1-5" { return "Weekdays at \(time)" }
        let days = parts[4].split(separator: ",").compactMap { Int($0) }.filter { (0 ... 7).contains($0) }
        guard !days.isEmpty, days.count == parts[4].split(separator: ",").count else { return "Cron: \(cron)" }
        return days.map { cronDays[$0] }.joined(separator: ", ") + " at \(time)"
    }
}
