import Foundation

/// One machine's live connection (/ws, or /ws?machine=<id> for a paired machine, relayed by the
/// one the app is connected to). It comes back by itself after a drop, waiting a little longer
/// each time, and says when it's open again so the conversations on screen subscribe anew.
@MainActor
final class LiveSocket {
    let machine: String
    private let server: URL
    private let key: String
    private var task: URLSessionWebSocketTask?
    private var retry = 0
    private var stopped = false
    private var opened = Date.distantPast

    /// Each message from the server, as it came (JSON text).
    var onMessage: @MainActor (Data) -> Void = { _ in }
    /// The socket is open (again).
    var onOpen: @MainActor () -> Void = {}
    private(set) var isOpen = false

    init(server: URL, key: String, machine: String) {
        self.server = server
        self.key = key
        self.machine = machine
    }

    func start() {
        stopped = false
        open()
    }

    func stop() {
        stopped = true
        isOpen = false
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
    }

    /// The app is back on screen. Closed: open it now, not when the next try comes round. Open: it
    /// may have died while the iPhone slept without saying so, so ask, and open it anew if nothing
    /// answers.
    func wake() {
        guard !stopped else { return }
        retry = 0
        guard let task else { return open() }
        guard isOpen else {
            // Just now being opened: let it.
            if Date().timeIntervalSince(opened) > 5 { reopen() }
            return
        }
        Task { @MainActor [weak self] in
            let alive = await Self.answers(task)
            guard let self, !alive, self.task === task, !self.stopped else { return }
            self.reopen()
        }
    }

    private static func answers(_ task: URLSessionWebSocketTask) async -> Bool {
        await withCheckedContinuation { done in
            let once = Once(done)
            task.sendPing { error in once.say(error == nil) }
            Task {
                try? await Task.sleep(for: .seconds(3))
                once.say(false)
            }
        }
    }

    private func reopen() {
        let old = task
        task = nil
        isOpen = false
        old?.cancel(with: .goingAway, reason: nil)
        open()
    }

    func send(_ message: [String: Any]) {
        guard isOpen, let data = try? JSONSerialization.data(withJSONObject: message),
              let text = String(data: data, encoding: .utf8) else { return }
        task?.send(.string(text)) { _ in }
    }

    private func open() {
        guard !stopped else { return }
        var parts = URLComponents(url: ResonantAPI.address(server, "/ws"), resolvingAgainstBaseURL: false)!
        parts.scheme = parts.scheme == "http" ? "ws" : "wss"
        if machine != localMachine { parts.queryItems = [URLQueryItem(name: "machine", value: machine)] }
        var request = URLRequest(url: parts.url!)
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        let task = URLSession.shared.webSocketTask(with: request)
        // A turn's rows come in one message, with the pictures you sent in them. The usual limit is
        // 1 MB, and going over it closes the socket: it would open, get the same message, and close again.
        task.maximumMessageSize = 64 * 1024 * 1024
        opened = Date()
        self.task = task
        task.resume()
        // A socket counts as open once its first message arrives (the server says hello).
        receive(on: task)
    }

    private func receive(on task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.task === task else { return }
                switch result {
                case let .success(message):
                    if !self.isOpen {
                        self.isOpen = true
                        self.retry = 0
                        self.onOpen()
                    }
                    switch message {
                    case let .string(text): self.onMessage(Data(text.utf8))
                    case let .data(data): self.onMessage(data)
                    @unknown default: break
                    }
                    self.receive(on: task)
                case .failure:
                    self.dropped()
                }
            }
        }
    }

    private func dropped() {
        isOpen = false
        task = nil
        guard !stopped else { return }
        retry += 1
        let wait = min(30.0, pow(2.0, Double(min(retry, 5))))
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            // Opened meanwhile (the app came back on screen).
            guard let self, self.task == nil else { return }
            self.open()
        }
    }
}

/// Answers a continuation with whichever comes first.
private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done: CheckedContinuation<Bool, Never>?

    init(_ done: CheckedContinuation<Bool, Never>) { self.done = done }

    func say(_ value: Bool) {
        lock.lock()
        let waiting = done
        done = nil
        lock.unlock()
        waiting?.resume(returning: value)
    }
}
