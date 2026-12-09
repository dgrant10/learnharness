import Foundation
import XCTest
@testable import LearnHarness

final class LearnHarnessAPITests: XCTestCase {
    func testTodayAndStudyActionsUseExistingRoutes() async throws {
        let api = try client { request in
            let url = try XCTUnwrap(request.url)
            switch url.path {
            case "/api/study-goals":
                XCTAssertEqual(request.httpMethod, "GET")
                XCTAssertEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
                               [URLQueryItem(name: "tz", value: "America/Denver")])
                return (200, "application/json", try Self.fixture("today.json"))
            case "/api/study-goals/launch", "/api/study-goals/skip":
                let body = try Self.body(request)
                XCTAssertEqual(body["goalId"] as? String, "g")
                XCTAssertEqual(body["skillId"] as? String, "s")
                XCTAssertEqual(body["tz"] as? String, "America/Denver")
                if url.path.hasSuffix("launch") {
                    XCTAssertEqual(body["type"] as? String, "teach")
                    return (200, "application/json", try Self.fixture("launch.json"))
                }
                XCTAssertNil(body["type"])
                return (200, "application/json", Data(#"{"ok":true}"#.utf8))
            default:
                XCTFail("Unexpected path \(url.path)")
                return (404, "application/json", Data())
            }
        }

        let today = try await api.today()
        let block = try XCTUnwrap(today.queue.upcoming.first)
        let course = try XCTUnwrap(today.goal(for: block))
        XCTAssertTrue(course.isACT301)
        XCTAssertEqual(course.courseName, "ACT 301")
        XCTAssertTrue(course.supportsWorkedProblems)
        XCTAssertEqual(course.skills.sorted { $0.order < $1.order }.first?.partLabels, ["Multiple choice"])
        XCTAssertEqual(today.progress[0].skills[1].status, "verified")
        XCTAssertEqual(block.minutes, 15)
        XCTAssertEqual(block.deadline?.timeIntervalSince1970, 1_796_857_200)
        XCTAssertEqual(today.queue.done.first?.chatId, "c")

        let launch = try await api.launch(block)
        XCTAssertEqual(launch.chatId, "c")
        XCTAssertTrue(launch.needsOpening)
        try await api.skip(block)
    }

    @MainActor
    func testChatSendStreamAndNavigation() async throws {
        let api = try client { request in
            let url = try XCTUnwrap(request.url)
            switch url.path {
            case "/api/chats/c":
                return (200, "application/json", try Self.fixture("chat.json"))
            case "/api/chat":
                let body = try Self.body(request)
                XCTAssertEqual(body["chatId"] as? String, "c")
                XCTAssertEqual(body["input"] as? [String: String], ["type": "text", "text": "Start with FIFO."])
                return (200, "application/json", Data(#"{"ok":true}"#.utf8))
            case "/api/chats/c/stream":
                XCTAssertEqual(request.value(forHTTPHeaderField: "Accept"), "text/event-stream")
                return (200, "text/event-stream", try Self.fixture("turn.sse"))
            case "/api/study-goals/navigate":
                let body = try Self.body(request)
                XCTAssertEqual(body["chatId"] as? String, "c")
                XCTAssertEqual(body["next"] as? Bool, false)
                return (200, "application/json", Data("null".utf8))
            default:
                XCTFail("Unexpected path \(url.path)")
                return (404, "application/json", Data())
            }
        }
        let chat = try await api.chat("c")
        XCTAssertEqual(chat.messages.filter(\.isVisible).map(\.text), [
            "Help me study inventory valuation.", "Let’s compare FIFO and LIFO.", "Start with FIFO."
        ])
        try await api.send("Start with FIFO.", to: chat.id)
        var snapshots: [String] = []
        try await api.streamChat(chat.id) { event in
            if event.type == "message_update", let text = event.message?.text { snapshots.append(text) }
        }
        XCTAssertEqual(snapshots, ["FIFO", "FIFO uses older costs first."])
        let next = try await api.leaveChat(chat.id, next: false)
        XCTAssertNil(next)
    }

    func testRehearsalStartAndSubmit() async throws {
        let api = try client { request in
            XCTAssertEqual(request.url?.path, "/api/study-goals/rehearsal")
            let body = try Self.body(request)
            XCTAssertEqual(body["goalId"] as? String, "g")
            if let id = body["id"] as? String {
                XCTAssertEqual(id, "r")
                XCTAssertEqual(body["answers"] as? [String: String], ["q1": "0", "q2": "100"])
                return (200, "application/json", try Self.fixture("rehearsal-result.json"))
            }
            XCTAssertEqual(body["withProblems"] as? Bool, true)
            return (200, "application/json", try Self.fixture("rehearsal.json"))
        }
        let rehearsal = try await api.startRehearsal(goalID: "g", withProblems: true)
        XCTAssertNil(rehearsal.result)
        XCTAssertFalse(rehearsal.isComplete(["q1": "0", "q2": " "]))
        let answers = ["q1": "0", "q2": "100"]
        XCTAssertTrue(rehearsal.isComplete(answers))
        let graded = try await api.submitRehearsal(goalID: "g", id: rehearsal.id, answers: answers)
        XCTAssertEqual(graded.result?.score, Rehearsal.target)
        XCTAssertEqual(graded.result?.verdicts.map(\.correct), [true, false])
    }

    func testMissingMacAndAccessRefusalHaveDifferentMessages() async throws {
        for address in ["http://mac.example.ts.net", "https://mac.example.com", "https://mac.example.ts.net/api"] {
            XCTAssertThrowsError(try LearnHarnessAPI(address: address))
        }
        let offline = try client { _ in throw URLError(.cannotConnectToHost) }
        do {
            _ = try await offline.today()
            XCTFail("Expected a connection error")
        } catch {
            XCTAssertEqual(error.localizedDescription, "Can't reach your Mac: is it awake and on Tailscale?")
        }

        let refused = try client { _ in
            (403, "application/json", Data(#"{"error":"This Tailscale user is not allowed."}"#.utf8))
        }
        do {
            _ = try await refused.today()
            XCTFail("Expected HTTP 403")
        } catch let APIError.http(code, message) {
            XCTAssertEqual(code, 403)
            XCTAssertEqual(message, "This Tailscale user is not allowed.")
        }
    }

    private func client(_ handler: @escaping FixtureProtocol.Handler) throws -> LearnHarnessAPI {
        FixtureProtocol.handler = handler
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureProtocol.self]
        let session = URLSession(configuration: config)
        addTeardownBlock {
            session.invalidateAndCancel()
            FixtureProtocol.handler = nil
        }
        return try LearnHarnessAPI(address: "https://mac.example.ts.net", session: session, timeZoneID: "America/Denver")
    }

    private static func fixture(_ name: String) throws -> Data {
        let base = name.split(separator: ".", maxSplits: 1).map(String.init)
        let url = try XCTUnwrap(Bundle(for: LearnHarnessAPITests.self).url(forResource: base[0], withExtension: base[1]))
        return try Data(contentsOf: url)
    }

    private static func body(_ request: URLRequest) throws -> [String: Any] {
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        let data: Data
        if let body = request.httpBody {
            data = body
        } else {
            let stream = try XCTUnwrap(request.httpBodyStream)
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 1024)
            var read = Data()
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                guard count > 0 else { break }
                read.append(contentsOf: buffer.prefix(count))
            }
            data = read
        }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
}

private final class FixtureProtocol: URLProtocol {
    typealias Handler = (URLRequest) throws -> (status: Int, contentType: String, data: Data)
    static var handler: Handler?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let response = try XCTUnwrap(Self.handler)(request)
            let http = try XCTUnwrap(HTTPURLResponse(url: request.url!, statusCode: response.status, httpVersion: "HTTP/1.1",
                                                   headerFields: ["Content-Type": response.contentType]))
            client?.urlProtocol(self, didReceive: http, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: response.data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
