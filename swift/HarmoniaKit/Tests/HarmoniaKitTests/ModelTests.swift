import XCTest
@testable import HarmoniaKit

final class ModelTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    /// The example in the contract between the server and the phone.
    private let summary = """
    {
      "user": "Alex", "at": 1766710000000,
      "server": { "name": "Alex's MacBook", "version": "2.3.1" },
      "badge": 3,
      "waiting": [ { "id": "m1", "channelId": "c1", "channel": "#launch", "kind": "permission", "agentId": "leo", "agent": "Leo", "avatar": "🦁", "text": "wants to use Bash", "ts": 1766709990000 } ],
      "working": [ { "agentId": "leo", "agent": "Leo", "avatar": "🦁", "channelId": "c1", "channel": "#launch", "what": "job", "jobId": "J-12", "title": "Fix the login page", "since": 1766709000000 } ],
      "channels": [ { "id": "c1", "name": "launch", "label": "#launch", "dm": false, "unread": 2, "last": { "author": "leo", "authorName": "Leo", "avatar": "🦁", "kind": "text", "text": "Done, the report is…", "ts": 1766709990000 } } ],
      "team": [ { "id": "leo", "name": "Leo", "avatar": "🦁", "role": "Architecture", "status": "working" } ]
    }
    """

    func testDecodesTheSummary() throws {
        let s = try decode(Summary.self, summary)
        XCTAssertEqual(s.user, "Alex")
        XCTAssertEqual(s.server.name, "Alex's MacBook")
        XCTAssertEqual(s.badge, 3)
        XCTAssertEqual(s.date, Date(timeIntervalSince1970: 1_766_710_000))
        XCTAssertEqual(s.waiting.first?.kind, .permission)
        XCTAssertEqual(s.waiting.first?.avatar, "🦁")
        XCTAssertEqual(s.working.first?.what, .job)
        XCTAssertEqual(s.working.first?.title, "Fix the login page")
        XCTAssertEqual(s.working.first?.startedAt, Date(timeIntervalSince1970: 1_766_709_000))
        XCTAssertEqual(s.channels.first?.unread, 2)
        XCTAssertEqual(s.channels.first?.last?.text, "Done, the report is…")
        XCTAssertEqual(s.team.first?.status, .working)
    }

    func testASummaryKeepsItsShapeThroughTheCache() throws {
        let s = try decode(Summary.self, summary)
        XCTAssertEqual(try JSONDecoder().decode(Summary.self, from: JSONEncoder().encode(s)), s)
    }

    func testUnknownWordsBecomeOther() throws {
        let s = try decode(Summary.self, """
        { "waiting": [ { "id": "m", "channelId": "c", "kind": "signature" } ],
          "working": [ { "agentId": "leo", "what": "meeting" } ],
          "team": [ { "id": "leo", "status": "on holiday" } ] }
        """)
        XCTAssertEqual(s.waiting.first?.kind, .other)
        XCTAssertEqual(s.working.first?.what, .other)
        XCTAssertEqual(s.team.first?.status, .other)
    }

    func testMissingFieldsBecomeDefaults() throws {
        let s = try decode(Summary.self, "{}")
        XCTAssertEqual(s.badge, 0)
        XCTAssertTrue(s.waiting.isEmpty && s.working.isEmpty && s.channels.isEmpty && s.team.isEmpty)
        XCTAssertEqual(s.server.name, "Mac")
        let c = try decode(Summary.Channel.self, #"{ "id": "c1", "name": "launch", "last": null }"#)
        XCTAssertEqual(c.label, "launch")
        XCTAssertNil(c.last)
    }

    func testABrokenItemIsLeftOutAndTheOthersStay() throws {
        let s = try decode(Summary.self, """
        { "badge": "three", "team": [ { "name": "no id" }, 7, null, { "id": "leo", "name": "Leo" } ], "waiting": {} }
        """)
        XCTAssertEqual(s.team.map(\.id), ["leo"])
        XCTAssertEqual(s.badge, 0)
        XCTAssertTrue(s.waiting.isEmpty)
    }

    func testNonsenseCountsDoNotCrash() throws {
        XCTAssertEqual(try decode(Summary.self, #"{ "badge": -4 }"#).badge, 0)
        XCTAssertEqual(try decode(Summary.self, #"{ "badge": 1e300 }"#).badge, 1_000_000)
    }

    func testDecodesMessages() throws {
        let m = try decode(ChannelMessages.self, """
        { "channel": { "id": "c1", "name": "launch", "label": "#launch", "dm": false },
          "messages": [ { "id": "m1", "author": "user", "authorName": "Alex", "avatar": "", "kind": "text", "text": "Hi", "ts": 1 },
                        { "id": "m2", "author": "leo", "authorName": "Leo", "avatar": "🦁", "kind": "hologram", "text": "Hello", "ts": 2 } ] }
        """)
        XCTAssertEqual(m.channel.label, "#launch")
        XCTAssertEqual(m.messages.map(\.id), ["m1", "m2"])
        XCTAssertEqual(m.messages.last?.kind, "hologram")
    }

    // MARK: The server's own answers

    func testFixtureSummary() throws {
        let data = try fixture("mobile-summary.json")
        let s = try JSONDecoder().decode(Summary.self, from: data)
        let raw = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        // Lenient decoding hides a renamed field, so count and compare against the raw JSON.
        for (key, count) in [("waiting", s.waiting.count), ("working", s.working.count), ("channels", s.channels.count), ("team", s.team.count)] {
            XCTAssertEqual((raw[key] as? [Any])?.count, count, key)
        }
        XCTAssertEqual(raw["user"] as? String, s.user)
        XCTAssertGreaterThan(s.at, 0)
        XCTAssertFalse(s.team.isEmpty)
        for w in s.waiting { XCTAssertFalse(w.kind == .other || w.agent.isEmpty || w.text.isEmpty || w.channel.isEmpty || w.ts == 0, "\(w)") }
        for w in s.working { XCTAssertFalse(w.what == .other || w.agent.isEmpty || w.channel.isEmpty || w.since == 0, "\(w)") }
        for c in s.channels { XCTAssertFalse(c.label.isEmpty || c.name.isEmpty, "\(c)") }
        for t in s.team { XCTAssertFalse(t.status == .other || t.name.isEmpty || t.avatar.isEmpty, "\(t)") }
    }

    func testFixtureMessages() throws {
        let m = try JSONDecoder().decode(ChannelMessages.self, from: fixture("mobile-messages.json"))
        XCTAssertFalse(m.channel.label.isEmpty)
        XCTAssertFalse(m.messages.isEmpty)
        for x in m.messages { XCTAssertFalse(x.author.isEmpty || x.authorName.isEmpty || x.ts == 0, "\(x)") }
        XCTAssertEqual(m.messages.map(\.ts), m.messages.map(\.ts).sorted())
    }

    func testFixtureHello() throws {
        let hello = try JSONDecoder().decode(Hello.self, from: fixture("mobile-hello.json"))
        XCTAssertEqual(hello.app, "harmonia")
        XCTAssertFalse(hello.name.isEmpty || hello.version.isEmpty)
    }

    func testFixturePair() throws {
        let answer = try JSONDecoder().decode(PairAnswer.self, from: fixture("mobile-pair.json"))
        XCTAssertFalse(answer.token.isEmpty || answer.device.id.isEmpty || answer.server.name.isEmpty)
    }
}
