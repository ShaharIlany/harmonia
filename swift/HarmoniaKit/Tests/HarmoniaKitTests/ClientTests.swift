import XCTest
@testable import HarmoniaKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class ClientTests: XCTestCase {
    private let mac = URL(string: "http://192.168.1.20:4750")!
    private var client: HarmoniaClient {
        HarmoniaClient(link: ServerLink(url: mac, token: "secret", serverName: "Alex's MacBook", user: "Alex", deviceId: "0a1b2c3d"), session: StubProtocol.session())
    }

    private func last() throws -> StubProtocol.Seen { try XCTUnwrap(StubProtocol.seen.last) }

    private func failure(_ work: () async throws -> Void) async throws -> HarmoniaError {
        do {
            try await work()
        } catch {
            return try XCTUnwrap(error as? HarmoniaError, "\(error)")
        }
        throw HarmoniaError(message: "Nothing was thrown", status: -1)
    }

    // MARK: What is asked

    func testSummaryRequest() async throws {
        StubProtocol.reply(200, #"{ "user": "Alex", "badge": 1 }"#)
        let summary = try await client.summary()
        XCTAssertEqual(summary.badge, 1)
        let request = try last().request
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.absoluteString, "http://192.168.1.20:4750/api/mobile/summary")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer secret")
        XCTAssertLessThanOrEqual(request.timeoutInterval, 10)
    }

    func testMessagesRequest() async throws {
        StubProtocol.reply(200, #"{ "channel": { "id": "a/b c" }, "messages": [] }"#)
        _ = try await client.messages(channel: "a/b c", limit: 5)
        XCTAssertEqual(try last().request.url?.absoluteString, "http://192.168.1.20:4750/api/mobile/channels/a%2Fb%20c/messages?limit=5")
    }

    func testPushRequest() async throws {
        StubProtocol.reply()
        try await client.registerPush(token: "abcd", env: "sandbox", topic: "local.harmonia.ios")
        let on = try last()
        XCTAssertEqual(on.request.httpMethod, "POST")
        XCTAssertEqual(on.request.url?.path, "/api/mobile/push")
        XCTAssertEqual(on.request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(on.json as? [String: String], ["token": "abcd", "env": "sandbox", "topic": "local.harmonia.ios"])
        try await client.registerPush(token: nil, env: "production", topic: "local.harmonia.ios")
        XCTAssertTrue(try last().json["token"] is NSNull, "No token must be sent as null, not left out")
    }

    func testSeenRequest() async throws {
        StubProtocol.reply()
        try await client.seen(channel: "c1", ts: 1_766_709_990_000)
        let seen = try last()
        XCTAssertEqual(seen.request.url?.path, "/api/mobile/seen")
        XCTAssertEqual(seen.json["channelId"] as? String, "c1")
        XCTAssertEqual(seen.json["ts"] as? Double, 1_766_709_990_000)
    }

    func testSendRequest() async throws {
        StubProtocol.reply()
        try await client.send(channel: "c1", text: "Hello 👋 \"there\"")
        let sent = try last()
        XCTAssertEqual(sent.request.url?.path, "/api/channels/c1/messages")
        XCTAssertEqual(sent.json as? [String: String], ["text": "Hello 👋 \"there\""])
    }

    func testAnswers() async throws {
        StubProtocol.reply()
        try await client.answerPermission(channel: "c1", messageId: "m1", allow: true)
        XCTAssertEqual(try last().request.url?.path, "/api/channels/c1/permission")
        XCTAssertEqual(try last().json as? [String: String], ["messageId": "m1", "decision": "once"])
        try await client.answerPermission(channel: "c1", messageId: "m1", allow: false)
        XCTAssertEqual(try last().json as? [String: String], ["messageId": "m1", "decision": "denied"])
        try await client.answerTools(channel: "c1", messageId: "m2", allow: true)
        XCTAssertEqual(try last().request.url?.path, "/api/channels/c1/tools")
        XCTAssertEqual(try last().json as? [String: String], ["messageId": "m2", "decision": "approved"])
        try await client.answerTools(channel: "c1", messageId: "m2", allow: false)
        XCTAssertEqual(try last().json as? [String: String], ["messageId": "m2", "decision": "denied"])
    }

    func testAnAddressWithAPathKeepsIt() {
        for base in ["https://mac.example/harmonia", "https://mac.example/harmonia/"] {
            XCTAssertEqual(HarmoniaClient.address(URL(string: base)!, "/mobile/hello").absoluteString, "https://mac.example/harmonia/mobile/hello")
        }
        XCTAssertEqual(HarmoniaClient.address(URL(string: "https://mac.example/")!, "/mobile/hello").absoluteString, "https://mac.example/mobile/hello")
    }

    // MARK: Pairing

    func testHello() async throws {
        StubProtocol.reply(200, #"{ "app": "harmonia", "name": "Alex's MacBook", "user": "Alex", "version": "2.3.1", "pairing": true }"#)
        let hello = try await HarmoniaClient.hello(mac, session: StubProtocol.session())
        XCTAssertEqual(hello, Hello(name: "Alex's MacBook", user: "Alex", version: "2.3.1", pairing: true))
        XCTAssertEqual(try last().request.url?.path, "/mobile/hello")
        XCTAssertNil(try last().request.value(forHTTPHeaderField: "Authorization"))
    }

    func testHelloFromSomethingElse() async throws {
        StubProtocol.reply(200, #"{ "app": "printer" }"#)
        let error = try await failure { _ = try await HarmoniaClient.hello(self.mac, session: StubProtocol.session()) }
        XCTAssertFalse(error.isUnreachable)
    }

    func testPair() async throws {
        StubProtocol.reply(200, #"{ "token": "t0ken", "device": { "id": "0a1b2c3d", "name": "Alex's iPhone" }, "user": "Alex", "server": { "name": "Alex's MacBook", "version": "2.3.1" } }"#)
        let link = try await HarmoniaClient.pair(url: mac, code: "ABCD2345", deviceName: "Alex's iPhone", model: "iPhone17,1", session: StubProtocol.session())
        XCTAssertEqual(link, ServerLink(url: mac, token: "t0ken", serverName: "Alex's MacBook", user: "Alex", deviceId: "0a1b2c3d"))
        XCTAssertEqual(try last().request.url?.path, "/mobile/pair")
        XCTAssertEqual(try last().json as? [String: String], ["code": "ABCD2345", "name": "Alex's iPhone", "platform": "ios", "model": "iPhone17,1"])
    }

    func testPairRefused() async throws {
        StubProtocol.reply(403, #"{ "error": "That code isn't right." }"#)
        let error = try await failure { _ = try await HarmoniaClient.pair(url: self.mac, code: "ABCD2345", deviceName: "x", model: "y", session: StubProtocol.session()) }
        XCTAssertEqual(error, HarmoniaError(message: "That code isn't right.", status: 403))
    }

    // MARK: What goes wrong

    func testTheServersSentenceIsTheError() async throws {
        StubProtocol.reply(401, #"{ "error": "This phone isn't paired with this Mac." }"#)
        let error = try await failure { _ = try await self.client.summary() }
        XCTAssertEqual(error.message, "This phone isn't paired with this Mac.")
        XCTAssertEqual(error.localizedDescription, error.message)
        XCTAssertTrue(error.isUnpaired)
    }

    func testAnErrorWithoutASentence() async throws {
        StubProtocol.reply(502, "<html>Bad gateway</html>")
        let error = try await failure { try await self.client.send(channel: "c1", text: "x") }
        XCTAssertEqual(error.status, 502)
        XCTAssertTrue(error.message.contains("Alex's MacBook"))
    }

    func testNoAnswer() async throws {
        StubProtocol.fail(.timedOut)
        let error = try await failure { _ = try await self.client.summary() }
        XCTAssertTrue(error.isUnreachable)
        XCTAssertTrue(error.message.contains("Alex's MacBook"))
    }

    func testAnUnreadableAnswer() async throws {
        StubProtocol.reply(200, "not json")
        let error = try await failure { _ = try await self.client.summary() }
        XCTAssertEqual(error.status, 200)
        XCTAssertFalse(error.isUnreachable)
    }
}
