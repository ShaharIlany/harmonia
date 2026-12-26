import XCTest
@testable import HarmoniaKit

final class StoreTests: XCTestCase {
    private var suite = ""
    private var defaults: UserDefaults!
    private var vault: MemoryVault!
    private var storage: LinkStorage { LinkStorage(defaults: defaults, vault: vault) }
    private let link = ServerLink(url: URL(string: "http://192.168.1.20:4750")!, token: "s3cret", serverName: "Alex's MacBook", user: "Alex", deviceId: "0a1b2c3d")

    override func setUp() {
        suite = "harmonia-tests-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
        vault = MemoryVault()
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
    }

    private func summary(waiting ids: [String] = []) -> Summary {
        Summary(user: "Alex", at: 1, server: .init(name: "Mac", version: "1"), badge: ids.count,
                waiting: ids.map { .init(id: $0, channelId: "c1", channel: "#launch", kind: .permission, agentId: "leo", agent: "Leo", avatar: "🦁", text: "wants to use Bash", ts: 1) },
                working: [], channels: [], team: [])
    }

    func testSavesAndClears() {
        XCTAssertNil(storage.load())
        storage.save(link)
        XCTAssertEqual(storage.load(), link)
        storage.clear()
        XCTAssertNil(storage.load())
        XCTAssertNil(vault.token)
    }

    func testTheTokenStaysOutOfUserDefaults() {
        storage.save(link)
        let kept = defaults.data(forKey: LinkStorage.key).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        XCTAssertTrue(kept.contains("0a1b2c3d"))
        XCTAssertFalse(kept.contains("s3cret"))
    }

    func testATokenWithoutTheRestIsNoPairing() {
        vault.token = "left over from a deleted app"
        XCTAssertNil(storage.load())
        XCTAssertNil(storage.details())
    }

    func testALockedKeychainIsNotTheSameAsUnpaired() {
        storage.save(link)
        vault.token = nil
        XCTAssertNil(storage.load())
        XCTAssertNotNil(storage.details())
    }

    func testTheCacheKeepsAnswersAndTheirAge() {
        let cache = WidgetCache(defaults: defaults)
        XCTAssertNil(cache.summary())
        let then = Date(timeIntervalSince1970: 1_766_710_000)
        cache.save(summary(waiting: ["m1"]), at: then)
        XCTAssertEqual(cache.summary()?.value, summary(waiting: ["m1"]))
        XCTAssertEqual(cache.summary()?.savedAt, then)
        let messages = ChannelMessages(channel: .init(id: "c1", name: "launch", label: "#launch", dm: false), messages: [])
        cache.save(messages, at: then)
        XCTAssertEqual(cache.messages(channel: "c1")?.value, messages)
        XCTAssertNil(cache.messages(channel: "c2"))
    }

    func testAnAnsweredRequestLeavesTheCache() {
        let cache = WidgetCache(defaults: defaults)
        cache.save(summary(waiting: ["m1", "m2"]))
        cache.forgetWaiting("m1")
        XCTAssertEqual(cache.summary()?.value.waiting.map(\.id), ["m2"])
    }

    func testAnotherPairingDropsWhatWasKept() {
        storage.save(link)
        let cache = WidgetCache(defaults: defaults)
        cache.save(summary())
        storage.save(link)
        XCTAssertNotNil(cache.summary(), "The same pairing keeps its cache")
        var other = link
        other.deviceId = "ffffffff"
        storage.save(other)
        XCTAssertNil(cache.summary())
    }
}
