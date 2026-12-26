import Foundation
import XCTest
@testable import HarmoniaKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Answers a URLSession's requests in the test itself, and keeps what was asked.
final class StubProtocol: URLProtocol {
    struct Seen {
        var request: URLRequest
        var body: Data
    }

    static var answer: (URLRequest) throws -> (Int, Data) = { _ in (200, Data("{}".utf8)) }
    static var seen: [Seen] {
        get { lock.withLock { kept } }
        set { lock.withLock { kept = newValue } }
    }

    /// Requests that run side by side arrive on different threads.
    private static let lock = NSLock()
    private static var kept: [Seen] = []

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        return URLSession(configuration: configuration)
    }

    /// Every request gets this answer.
    static func reply(_ status: Int = 200, _ json: String = "{\"ok\":true}") {
        seen = []
        answer = { _ in (status, Data(json.utf8)) }
    }

    static func fail(_ code: URLError.Code) {
        seen = []
        answer = { _ in throw URLError(code) }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        // URLSession turns a request's body into a stream before a protocol sees it.
        let seen = Seen(request: request, body: request.httpBody ?? Self.readAll(request.httpBodyStream))
        Self.lock.withLock { Self.kept.append(seen) }
        do {
            let (status, data) = try Self.answer(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    private static func readAll(_ stream: InputStream?) -> Data {
        guard let stream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { return data }
            data.append(contentsOf: buffer[0..<count])
        }
    }
}

extension StubProtocol.Seen {
    var json: [String: Any] { (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:] }
}

/// A real answer of the server, written by its own tests (tests/fixtures/mobile-*.json), so that the TypeScript and
/// the Swift side can't drift apart. Without the file the test is skipped, except on GitHub: there a skip would go
/// unnoticed for good.
func fixture(_ name: String, file: String = #filePath) throws -> Data {
    let root = URL(fileURLWithPath: file).deletingLastPathComponent().appendingPathComponent("../../../..").standardizedFileURL
    let path = root.appendingPathComponent("tests/fixtures/\(name)")
    if !FileManager.default.fileExists(atPath: path.path), ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == nil { throw XCTSkip("No \(name)") }
    return try Data(contentsOf: path)
}

/// Keeps the token in memory.
final class MemoryVault: TokenVault {
    var token: String?
    func read() -> String? { token }
    func write(_ token: String) { self.token = token }
    func erase() { token = nil }
}
