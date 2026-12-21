import Foundation

/// Made-up answers for the settings pages in `-demo YES` (the screenshots use them). A change is
/// kept while the app runs, so the switches work.
enum DemoSettings {
    private static var changed: [String: [String: Any]] = [:]

    static func answer(_ method: String, _ path: String, _ json: [String: Any]?, machine: String) throws -> Data {
        let clean = path.split(separator: "?").first.map(String.init) ?? path
        // A change to part of a page answers with that page.
        let page = pages[clean] != nil ? clean : parents.first { clean.hasPrefix($0) } ?? clean
        guard var now = changed[machine + page] ?? pages[page].flatMap(read) else { return Data("{}".utf8) }
        if method == "PATCH", page == clean, let json {
            for (key, value) in json {
                if let part = value as? [String: Any], let before = now[key] as? [String: Any] {
                    now[key] = before.merging(part) { $1 }
                } else {
                    now[key] = value
                }
            }
            changed[machine + page] = now
        }
        return try JSONSerialization.data(withJSONObject: now)
    }

    private static func read(_ text: String) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: Data(filled(text).utf8))) as? [String: Any]
    }

    /// "@-12" is twelve minutes ago in milliseconds, "@-12i" the same as a date in text, and
    /// "@8h" the next time it's 8 o'clock.
    private static func filled(_ text: String) -> String {
        let now = Date()
        let next = text.replacing(#/@(\d+)h/#) { match in
            let date = Calendar.current.nextDate(after: now, matching: DateComponents(hour: Int(match.output.1), minute: 0), matchingPolicy: .nextTime)
            return (date ?? now).ISO8601Format()
        }
        return next.replacing(#/@([+-]\d+)(i?)/#) { match in
            let date = now.addingTimeInterval((Double(match.output.1) ?? 0) * 60)
            return match.output.2.isEmpty ? "\(Int(date.timeIntervalSince1970 * 1000))" : date.ISO8601Format()
        }
    }

    private static let parents = ["/devices", "/peers", "/routines", "/extensions", "/terminals", "/versions", "/diagnostics", "/voice-server"]

    private static let pages: [String: String] = [
        "/settings": """
        {"defaults": {"effort": "high"}, "claudeDefaults": {"model": "default"}, "idleCloseMinutes": 30, "liveWindowMinutes": 5,
         "modPanes": true, "timeZone": "Europe/London", "agentName": "Wren", "tellAgent": true, "contextNote": "half", "homeNote": true,
         "claudeArtifacts": false, "noResume": ["s-sunday"], "carryOn": true, "voiceListening": "words", "speechModel": "auto",
         "speechModels": [{"id": "parakeet", "label": "Parakeet", "mb": 640, "english": true, "installed": true, "recommended": true},
                          {"id": "whisper-small", "label": "Whisper small", "mb": 480, "english": false, "installed": false, "recommended": false}],
         "speechStatus": "Parakeet on this machine."}
        """,
        "/agent-orientation": """
        {"text": "You're Wren, in Resonant: the page and the iPhone app the person reads you in.\\n\\nHome is yours to keep: a note on the mantel, a countdown, a card."}
        """,
        "/routines": """
        {"timeZone": "Europe/London", "routines": [
          {"id": "r1", "name": "Morning check", "prompt": "Look at tonight's forecast and say which beds need water today.", "enabled": true,
           "schedule": {"kind": "cron", "cron": "0 8 * * *"}, "target": {"kind": "new", "cwd": "/home/wren/garden-app"}, "nextRun": "@8h"},
          {"id": "r2", "name": "Evening watering", "prompt": "Check the timer ran, and say so in one line.", "enabled": true,
           "schedule": {"kind": "cron", "cron": "0 18 * * *"}, "target": {"kind": "session", "sessionId": "s-timer"}, "nextRun": "@18h"},
          {"id": "r3", "name": "Welcome back", "prompt": "Say what changed while I was away.", "enabled": false,
           "schedule": {"kind": "when", "conditions": [{"type": "back", "minutes": 240}], "cooldownMinutes": 360}, "target": {"kind": "session", "sessionId": "s-pages"}, "lastRunAt": "@-3000i"}]}
        """,
        "/extensions": """
        {"folder": "/home/wren", "home": "/home/wren", "openSessions": 2, "agents": [],
         "mcp": [
          {"name": "garden-almanac", "status": "connected", "source": "user", "transport": "stdio", "target": "npx -y @example/garden-almanac", "version": "1.4.0",
           "tools": [{"name": "look_up_planting_calendar", "description": "When to sow and plant out, by place and plant."}, {"name": "frost_dates", "description": "The first and last frost for a place."}]},
          {"name": "weather", "status": "needs-auth", "source": "user", "transport": "http", "target": "https://weather.example.com/mcp", "tools": []},
          {"name": "photos", "status": "disabled", "source": "user", "transport": "stdio", "target": "photo-mcp", "tools": []},
          {"name": "plugin:site-kit:links", "status": "failed", "source": "plugin", "plugin": "site-kit", "transport": "stdio", "target": "node links.js", "error": "The command wasn't found.", "tools": []},
          {"name": "resonant", "status": "connected", "source": "sdk", "transport": "sdk", "target": "", "tools": [{"name": "context", "description": "How full the context window is."}]}],
         "skills": [
          {"name": "bed-planner", "description": "Lays out beds so neighbours get on.", "source": "user", "state": "on"},
          {"name": "seed-order", "description": "Builds a seed order from last year's notes.", "source": "user", "state": "name-only"},
          {"name": "check-links", "description": "Finds broken links on a site.", "source": "plugin", "plugin": "site-kit", "state": "on"},
          {"name": "review", "description": "Reviews a change before it goes in.", "source": "builtin", "state": "user-invocable-only"}],
         "plugins": [
          {"id": "site-kit@example-market", "name": "site-kit", "marketplace": "example-market", "version": "2.1.0", "scope": "user", "enabled": true, "kind": "marketplace", "description": "Links, sitemaps and a preview check.", "errors": []},
          {"id": "tide-clock@example-market", "name": "tide-clock", "marketplace": "example-market", "version": "0.3.2", "scope": "user", "enabled": false, "kind": "marketplace", "description": "A pane with the tides beside the chat.", "errors": []}]}
        """,
        "/terminals": """
        {"available": true, "allowed": true, "viaPeer": false, "enabled": true, "peers": false, "shell": "bash",
         "shells": [{"id": "bash", "label": "bash"}, {"id": "zsh", "label": "zsh"}],
         "terminals": [{"id": "t1", "title": "bash 1", "cwd": "/home/wren/garden-app", "createdAt": @-34, "exitCode": null}]}
        """,
        "/keep/settings": #"{"on": true, "shelves": ["ledger", "shelf"], "note": true}"#,
        "/usage": """
        {"total": {"input": 184000, "output": 912000, "cacheRead": 48200000, "cacheWrite5m": 2100000, "cacheWrite1h": 0, "costUsd": 61.4, "messages": 1284},
         "sessions": [
          {"sessionId": "s-map", "usage": {"input": 1, "output": 1, "cacheRead": 1, "cacheWrite5m": 0, "cacheWrite1h": 0, "costUsd": 18.2, "messages": 310}},
          {"sessionId": "s-timer", "usage": {"input": 1, "output": 1, "cacheRead": 1, "cacheWrite5m": 0, "cacheWrite1h": 0, "costUsd": 9.75, "messages": 164}},
          {"sessionId": "s-frost", "usage": {"input": 1, "output": 1, "cacheRead": 1, "cacheWrite5m": 0, "cacheWrite1h": 0, "costUsd": 4.1, "messages": 88}}]}
        """,
        "/voice-server": """
        {"connected": true, "server": "studio-pc", "url": "https://studio-pc.example.ts.net:10000", "keyName": "studio-pc", "on": true, "status": {"state": "on", "card": "RTX"}}
        """,
        "/speaking": """
        {"choice": "voice-server", "elevenlabs": {"hasKey": false, "voiceId": "", "model": "eleven_v3"}, "elevenlabsModels": [{"id": "eleven_v3", "label": "Eleven v3"}]}
        """,
        "/diagnostics": """
        {"machine": "studio-pc", "pid": 4210, "startedAt": @-3100, "now": @+0, "node": "v24.4.0", "platform": "linux", "arch": "x64",
         "clod": {"version": "4.0.0", "commit": "4f2c1ab"}, "sdk": {"version": "0.4.12", "claudeCodeVersion": "2.4.12"},
         "lastStop": {"at": @-3101, "how": "clean"}, "carried": [],
         "sessions": [
          {"sessionId": "s-squash", "title": "Squash in Bed C", "cwd": "/home/wren/garden-app", "status": "waiting", "mode": "default", "lastActivity": @-4, "waiting": 1},
          {"sessionId": "s-timer", "title": "Watering timer", "cwd": "/home/wren/garden-app", "status": "running", "mode": "default", "lastActivity": @-1, "turnSince": @-3, "waiting": 0}],
         "clientErrors": [], "log": [{"at": @-3100, "stream": "out", "text": "Resonant is listening on port 3199"}, {"at": @-34, "stream": "out", "text": "[terminal] opened bash 1"}]}
        """,
        "/versions": """
        {"clod": {"version": "4.0.0", "commit": "4f2c1ab"}, "canRestart": true, "busy": false,
         "builtin": {"version": "2.4.12", "sdk": "0.4.12", "latest": "2.4.14", "source": "repo"},
         "cli": {"version": "2.4.14", "latest": "2.4.14"}}
        """,
        "/peers": #"{"peers": [{"id": "p1", "name": "cloud-box", "createdAt": @-90000, "lastUsedAt": @-8}]}"#,
        "/devices": """
        {"devices": [{"id": "d1", "name": "Wren's iPhone", "createdAt": @-20000, "lastUsedAt": @-0, "current": true},
                     {"id": "d2", "name": "Robin's iPad", "createdAt": @-50000, "lastUsedAt": @-1500, "current": false}]}
        """,
    ]
}
