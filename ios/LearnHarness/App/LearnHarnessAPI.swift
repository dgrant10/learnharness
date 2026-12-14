import Foundation

enum APIError: LocalizedError {
    case invalidAddress
    case offline
    case http(Int, String?)
    case invalidResponse
    case interruptedStream
    case turn(String)

    var errorDescription: String? {
        switch self {
        case .invalidAddress: return "Enter your Mac’s HTTPS Tailscale address in Settings."
        case .offline: return "Can't reach your Mac: is it awake and on Tailscale?"
        case let .http(status, message): return message ?? "The Mac returned HTTP \(status)."
        case .invalidResponse: return "The Mac returned an unexpected response. Check that LearnHarness is up to date."
        case .interruptedStream: return "The reply stream ended early. Retry to refresh the chat."
        case let .turn(message): return message
        }
    }

    static func connectionError(_ error: Error) -> Error {
        guard let error = error as? URLError else { return error }
        switch error.code {
        case .cancelled: return CancellationError()
        case .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .notConnectedToInternet,
                .networkConnectionLost, .timedOut, .internationalRoamingOff, .dataNotAllowed:
            return APIError.offline
        default: return error
        }
    }
}

struct LearnHarnessAPI {
    private struct Acknowledgement: Decodable { let ok: Bool }
    private struct Failure: Decodable { let error: String }
    private struct BlockRequest: Encodable {
        let goalId: String
        let skillId: String
        let type: String?
        let tz: String
    }
    private struct MessageRequest: Encodable {
        struct Input: Encodable {
            let type = "text"
            let text: String
        }
        let chatId: String
        let input: Input
    }
    private struct NavigationRequest: Encodable {
        let chatId: String
        let tz: String
        let next: Bool
    }
    private struct RehearsalRequest: Encodable {
        let goalId: String
        var id: String?
        var answers: [String: String]?
        var withProblems: Bool?
    }

    private let origin: URL
    private let session: URLSession
    private let timeZoneID: String

    init(address: String, session: URLSession = .shared, timeZoneID: String = TimeZone.current.identifier) throws {
        let value = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: value),
              components.scheme?.lowercased() == "https",
              let host = components.host, host.lowercased().hasSuffix(".ts.net"),
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              components.path.isEmpty || components.path == "/",
              let origin = components.url else {
            throw APIError.invalidAddress
        }
        self.origin = origin
        self.session = session
        self.timeZoneID = timeZoneID
    }

    func today() async throws -> Today {
        var components = URLComponents(url: url(["api", "study-goals"]), resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "tz", value: timeZoneID)]
        return try await decode(URLRequest(url: components.url!))
    }

    func launch(_ block: StudyBlock) async throws -> StudyLaunch {
        try await post(["api", "study-goals", "launch"], BlockRequest(
            goalId: block.goalId, skillId: block.skillId, type: block.type, tz: timeZoneID
        ))
    }

    func skip(_ block: StudyBlock) async throws {
        let result: Acknowledgement = try await post(["api", "study-goals", "skip"], BlockRequest(
            goalId: block.goalId, skillId: block.skillId, type: nil, tz: timeZoneID
        ))
        guard result.ok else { throw APIError.invalidResponse }
    }

    func chat(_ id: String) async throws -> ChatRecord {
        try await decode(URLRequest(url: url(["api", "chats", id])))
    }

    func send(_ text: String, to id: String) async throws {
        let result: Acknowledgement = try await post(["api", "chat"], MessageRequest(chatId: id, input: .init(text: text)))
        guard result.ok else { throw APIError.invalidResponse }
    }

    func leaveChat(_ id: String, next: Bool) async throws -> StudyLaunch? {
        try await post(["api", "study-goals", "navigate"], NavigationRequest(chatId: id, tz: timeZoneID, next: next))
    }

    func startRehearsal(goalID: String, withProblems: Bool) async throws -> Rehearsal {
        try await post(["api", "study-goals", "rehearsal"],
                       RehearsalRequest(goalId: goalID, withProblems: withProblems), timeout: 180)
    }

    func submitRehearsal(goalID: String, id: String, answers: [String: String]) async throws -> Rehearsal {
        try await post(["api", "study-goals", "rehearsal"],
                       RehearsalRequest(goalId: goalID, id: id, answers: answers), timeout: 180)
    }

    @MainActor
    func streamChat(_ id: String, onEvent: (ChatEvent) -> Void) async throws {
        var request = URLRequest(url: url(["api", "chats", id, "stream"]), timeoutInterval: 180)
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        do {
            let (bytes, response) = try await session.bytes(for: request)
            let http = try checkedResponse(response)
            if !(200..<300).contains(http.statusCode) {
                var body = Data()
                for try await byte in bytes {
                    body.append(byte)
                    if body.count == 16_384 { break }
                }
                try validateStatus(http, body: body)
            }
            guard http.mimeType == "text/event-stream" else { throw APIError.invalidResponse }
            var parser = EventStreamParser()
            for try await byte in bytes {
                guard let frame = parser.push(byte) else { continue }
                switch frame {
                case .done: return
                case let .event(event): onEvent(event)
                }
            }
            try Task.checkCancellation()
            throw APIError.interruptedStream
        } catch {
            throw APIError.connectionError(error)
        }
    }

    private func url(_ segments: [String]) -> URL {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_~")
        var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        components.percentEncodedPath = "/" + segments.map {
            $0.addingPercentEncoding(withAllowedCharacters: allowed)!
        }.joined(separator: "/")
        return components.url!
    }

    private func post<T: Decodable, Body: Encodable>(
        _ path: [String], _ body: Body, timeout: TimeInterval = 60
    ) async throws -> T {
        var request = URLRequest(url: url(path), timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        return try await decode(request)
    }

    private func decode<T: Decodable>(_ request: URLRequest) async throws -> T {
        var request = request
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw APIError.connectionError(error)
        }
        try validateStatus(checkedResponse(response), body: data)
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError.invalidResponse
        }
    }

    private func checkedResponse(_ response: URLResponse) throws -> HTTPURLResponse {
        guard let http = response as? HTTPURLResponse, let url = http.url,
              url.scheme?.lowercased() == "https",
              url.host?.lowercased() == origin.host?.lowercased(),
              (url.port ?? 443) == (origin.port ?? 443) else { throw APIError.invalidResponse }
        return http
    }

    private func validateStatus(_ response: HTTPURLResponse, body: Data) throws {
        guard (200..<300).contains(response.statusCode) else {
            let message = (try? JSONDecoder().decode(Failure.self, from: body))?.error
            throw APIError.http(response.statusCode, message)
        }
    }
}

struct EventStreamParser {
    enum Frame {
        case event(ChatEvent)
        case done
    }

    private var line = Data()
    private var data: [String] = []

    mutating func push(_ byte: UInt8) -> Frame? {
        // AsyncBytes.lines drops the empty lines that delimit SSE events.
        guard byte == 0x0A else {
            line.append(byte)
            return nil
        }
        if line.last == 0x0D { line.removeLast() }
        let text = String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)
        return finishLine(text)
    }

    private mutating func finishLine(_ line: String) -> Frame? {
        if line.isEmpty {
            guard !data.isEmpty else { return nil }
            let payload = data.joined(separator: "\n")
            data.removeAll(keepingCapacity: true)
            if payload == "[DONE]" { return .done }
            return (try? JSONDecoder().decode(ChatEvent.self, from: Data(payload.utf8))).map(Frame.event)
        }
        if line.hasPrefix("data:") {
            let value = line.dropFirst(5)
            data.append(String(value.first == " " ? value.dropFirst() : value))
        }
        return nil
    }
}
