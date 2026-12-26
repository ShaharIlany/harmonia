import XCTest
@testable import HarmoniaKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

final class MacRouteTests: XCTestCase {
    private let home = URL(string: "http://192.168.1.20:4750")!
    private let tailscale = URL(string: "http://100.64.0.7:4750")!
    private let tunnel = URL(string: "https://mac.example")!
    private var suite = ""
    private var storage: LinkStorage!

    override func setUp() {
        suite = "harmonia-tests-\(UUID().uuidString)"
        storage = LinkStorage(defaults: UserDefaults(suiteName: suite)!, vault: MemoryVault())
        storage.save(link)
        storage.addresses = [home, tailscale, tunnel]
    }

    override func tearDown() {
        storage.defaults.removePersistentDomain(forName: suite)
    }

    private var link: ServerLink { ServerLink(url: home, token: "secret", serverName: "Mac", user: "Alex", deviceId: "0a1b2c3d") }
    private var route: MacRoute { MacRoute(link: link, storage: storage, session: StubProtocol.session()) }

    /// Only these hosts answer; at the others nobody is home.
    private func answering(_ hosts: Set<String>, status: Int = 200) {
        StubProtocol.seen = []
        StubProtocol.answer = { request in
            guard hosts.contains(request.url?.host ?? "") else { throw URLError(.timedOut) }
            if request.url?.path == "/mobile/hello" { return (200, Data(#"{ "app": "harmonia", "name": "Mac" }"#.utf8)) }
            return (status, Data(#"{ "user": "Alex", "error": "No." }"#.utf8))
        }
    }

    private func asked(_ path: String) -> [String] {
        StubProtocol.seen.map(\.request).filter { $0.url?.path == path }.compactMap { $0.url?.host }
    }

    func testAtHomeItAsksOnce() async throws {
        answering(["192.168.1.20"])
        _ = try await route.ask { try await $0.summary() }
        XCTAssertEqual(asked("/api/mobile/summary"), ["192.168.1.20"])
        XCTAssertEqual(asked("/mobile/hello"), [])
        XCTAssertNil(storage.route)
    }

    func testAwayItFindsTheOtherAddressAndRemembersIt() async throws {
        answering(["100.64.0.7"])
        _ = try await route.ask { try await $0.summary() }
        XCTAssertEqual(asked("/api/mobile/summary"), ["192.168.1.20", "100.64.0.7"])
        XCTAssertEqual(storage.route, tailscale)
        XCTAssertEqual(storage.load()?.url, home, "The app's own address stays")

        answering(["100.64.0.7"])
        _ = try await route.ask { try await $0.summary() }
        XCTAssertEqual(asked("/api/mobile/summary"), ["100.64.0.7"], "The next time it starts where it worked")
    }

    func testBackHomeTheRouteIsForgotten() async throws {
        storage.route = tailscale
        answering(["192.168.1.20"])
        _ = try await route.ask { try await $0.summary() }
        XCTAssertEqual(asked("/api/mobile/summary"), ["100.64.0.7", "192.168.1.20"])
        XCTAssertNil(storage.route)
    }

    func testTheTokenOnlyGoesAlongToASecureAddress() async throws {
        answering([])
        do {
            _ = try await route.ask { try await $0.summary() }
            XCTFail("Nobody answered")
        } catch let error as HarmoniaError {
            XCTAssertTrue(error.isUnreachable)
        }
        let hellos = StubProtocol.seen.map(\.request).filter { $0.url?.path == "/mobile/hello" }
        XCTAssertEqual(Set(hellos.compactMap { $0.url?.host }), ["100.64.0.7", "mac.example"])
        for hello in hellos {
            XCTAssertEqual(hello.value(forHTTPHeaderField: "Authorization"), hello.url?.scheme == "https" ? "Bearer secret" : nil)
        }
    }

    #if canImport(Darwin)
    /// Once an address answers, the questions to the others are cancelled, and a cancelled one that never ended would
    /// leave a widget waiting for good. That happens now and then with Linux's URLSession (about one time in ten, seen
    /// while writing this), so make sure that Apple's doesn't.
    func testCancellingTheOtherAddressesNeverHangs() async throws {
        for _ in 0..<300 {
            storage.route = nil
            answering(["100.64.0.7", "mac.example"])
            _ = try await route.ask { try await $0.summary() }
            XCTAssertNotNil(storage.route)
        }
    }
    #endif

    func testAnErrorIsAnAnswer() async throws {
        answering(["192.168.1.20", "100.64.0.7"], status: 401)
        do {
            _ = try await route.ask { try await $0.summary() }
            XCTFail("It said no")
        } catch let error as HarmoniaError {
            XCTAssertTrue(error.isUnpaired)
        }
        XCTAssertEqual(StubProtocol.seen.count, 1)
    }

    func testAnotherPairingForgetsTheAddresses() {
        storage.route = tailscale
        var other = link
        other.deviceId = "ffffffff"
        storage.save(other)
        XCTAssertEqual(storage.addresses, [])
        XCTAssertNil(storage.route)
    }
}
