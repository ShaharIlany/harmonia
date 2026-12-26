import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking // URLSession on Linux, where these sources can be tested without a Mac
#endif

/// Something went wrong between the phone and the Mac, as a sentence to show.
public struct HarmoniaError: Error, LocalizedError, Equatable {
    /// The server's own `{ "error": "…" }` when it answered with one.
    public var message: String
    /// The HTTP status, or 0 when no answer came at all.
    public var status: Int

    public init(message: String, status: Int) {
        self.message = message
        self.status = status
    }

    public var errorDescription: String? { message }
    /// The Mac didn't answer: it sleeps, or the phone is on another network. The pairing may be fine.
    public var isUnreachable: Bool { status == 0 }
    /// The Mac doesn't know this phone (any more): it was removed there, so pair again.
    public var isUnpaired: Bool { status == 401 }
}

/// Talks to the Mac's device API (phones.ts) for native code: pairing, widgets, push registration.
public struct HarmoniaClient: Sendable {
    public var link: ServerLink
    public var session: URLSession
    /// Seconds without an answer before giving up. Short, because iOS gives a widget only a few seconds to refresh,
    /// and a Mac on the same network answers at once or not at all.
    public var timeout: TimeInterval = 8

    public init(link: ServerLink, session: URLSession = .shared) {
        self.link = link
        self.session = session
    }

    // MARK: Before pairing

    /// Asks an address whether a Harmonia answers there. Through the tunnel, which the whole internet can reach, only a
    /// paired phone gets an answer: that takes its token.
    public static func hello(_ url: URL, token: String? = nil, session: URLSession = .shared) async throws -> Hello {
        // Shorter still: several addresses are tried, and most of them won't answer.
        var request = makeRequest(url, "/mobile/hello", timeout: 4)
        request.httpShouldHandleCookies = false
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let hello: Hello = try await decode(perform(request, session: session, name: url.host ?? "the Mac"))
        guard hello.app == "harmonia" else { throw HarmoniaError(message: "Something else than Harmonia answers at that address.", status: 200) }
        return hello
    }

    /// The first of these addresses where a Harmonia answers. `token` is this phone's, once it's paired, for the tunnel;
    /// a plain address is asked without it, since on another network that address may belong to someone else's machine.
    public static func firstAnswering(_ urls: [URL], token: String? = nil, session: URLSession = .shared) async -> URL? {
        await withTaskGroup(of: URL?.self) { group in
            for url in urls {
                group.addTask {
                    let secure = url.scheme?.lowercased() == "https"
                    return (try? await hello(url, token: secure ? token : nil, session: session)) == nil ? nil : url
                }
            }
            for await found in group {
                if let found {
                    group.cancelAll()
                    return found
                }
            }
            return nil
        }
    }

    /// Trades the code shown on the Mac for this phone's own token. The Mac shows that token only this once.
    public static func pair(url: URL, code: String, deviceName: String, model: String, session: URLSession = .shared) async throws -> ServerLink {
        let body = PairRequest(code: code, name: deviceName, platform: "ios", model: model)
        let request = try makeRequest(url, "/mobile/pair", body: body, timeout: 15)
        let answer: PairAnswer = try await decode(perform(request, session: session, name: url.host ?? "the Mac"))
        return ServerLink(url: url, token: answer.token, serverName: answer.server.name, user: answer.user, deviceId: answer.device.id)
    }

    // MARK: Paired

    public func summary() async throws -> Summary {
        try await get("/api/mobile/summary")
    }

    /// A channel's newest messages, oldest first.
    public func messages(channel: String, limit: Int) async throws -> ChannelMessages {
        try await get("/api/mobile/channels/\(Self.escape(channel))/messages", query: [URLQueryItem(name: "limit", value: String(limit))])
    }

    /// The token Apple gave this app for pushes, or nil to stop them. `env` is "sandbox" or "production".
    public func registerPush(token: String?, env: String, topic: String) async throws {
        try await post("/api/mobile/push", PushRequest(token: token, env: env, topic: topic))
    }

    /// The channel was read up to `ts` (milliseconds since 1970).
    public func seen(channel: String, ts: Double) async throws {
        try await post("/api/mobile/seen", SeenRequest(channelId: channel, ts: ts))
    }

    public func send(channel: String, text: String) async throws {
        try await post("/api/channels/\(Self.escape(channel))/messages", SendRequest(text: text))
    }

    /// Allow is for this one time: "always" also changes the channel's rules, which is a choice for the app itself.
    public func answerPermission(channel: String, messageId: String, allow: Bool) async throws {
        try await post("/api/channels/\(Self.escape(channel))/permission", PermissionRequest(messageId: messageId, decision: allow ? "once" : "denied"))
    }

    /// Gives a teammate the tools it asked for, or says no. For good, unlike a permission: they join its own list.
    public func answerTools(channel: String, messageId: String, allow: Bool) async throws {
        try await post("/api/channels/\(Self.escape(channel))/tools", PermissionRequest(messageId: messageId, decision: allow ? "approved" : "denied"))
    }

    // MARK: Requests

    private func get<T: Decodable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
        var request = Self.makeRequest(link.url, path, query: query, timeout: timeout)
        authorize(&request)
        return try await Self.decode(Self.perform(request, session: session, name: link.serverName))
    }

    private func post<Body: Encodable>(_ path: String, _ body: Body) async throws {
        var request = try Self.makeRequest(link.url, path, body: body, timeout: timeout)
        authorize(&request)
        _ = try await Self.perform(request, session: session, name: link.serverName)
    }

    private func authorize(_ request: inout URLRequest) {
        request.setValue("Bearer \(link.token)", forHTTPHeaderField: "Authorization")
        // The web view's cookie must not come along: the server asks a cookie for an Origin, which native code hasn't.
        request.httpShouldHandleCookies = false
    }

    private static func makeRequest(_ base: URL, _ path: String, query: [URLQueryItem] = [], timeout: TimeInterval) -> URLRequest {
        var request = URLRequest(url: address(base, path, query), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private static func makeRequest<Body: Encodable>(_ base: URL, _ path: String, body: Body, timeout: TimeInterval) throws -> URLRequest {
        var request = makeRequest(base, path, timeout: timeout)
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(body)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return request
    }

    /// `path` is already escaped. The base may end in a slash, or hold a path of its own behind a proxy.
    static func address(_ base: URL, _ path: String, _ query: [URLQueryItem] = []) -> URL {
        guard var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return base }
        var prefix = parts.percentEncodedPath
        while prefix.hasSuffix("/") { prefix.removeLast() }
        parts.percentEncodedPath = prefix + path
        parts.queryItems = query.isEmpty ? nil : query
        parts.fragment = nil
        return parts.url ?? base
    }

    /// One path segment: a slash in it must not become another segment.
    static func escape(_ segment: String) -> String {
        segment.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_.~"))) ?? segment
    }

    private static func perform(_ request: URLRequest, session: URLSession, name: String) async throws -> (Data, Int) {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw HarmoniaError(message: "\(name) doesn't answer. Check that the Mac is awake, that Harmonia is open there, and that this phone is on the same network.", status: 0)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let sentence = (try? JSONDecoder().decode(ErrorAnswer.self, from: data))?.error ?? ""
            throw HarmoniaError(message: sentence.isEmpty ? "\(name) answered with an error (\(status))." : sentence, status: status)
        }
        return (data, status)
    }

    private static func decode<T: Decodable>(_ answer: (Data, Int)) throws -> T {
        do {
            return try JSONDecoder().decode(T.self, from: answer.0)
        } catch {
            throw HarmoniaError(message: "The Mac's answer couldn't be read. Update Harmonia on the Mac and on this phone.", status: answer.1)
        }
    }
}

// What goes over the wire and nowhere else.

struct ErrorAnswer: Decodable {
    var error: String
}

struct PairRequest: Encodable {
    var code: String
    var name: String
    var platform: String
    var model: String
}

struct PairAnswer: Decodable {
    struct Device: Decodable {
        var id: String
    }

    var token: String
    var device: Device
    var user: String
    var server: Summary.Server

    enum CodingKeys: String, CodingKey {
        case token, device, user, server
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // Without a token or an id there is no pairing; the names are only for show.
        token = try c.decode(String.self, forKey: .token)
        device = try c.decode(Device.self, forKey: .device)
        user = c.text(.user)
        server = c.optional(.server) ?? Summary.Server(name: "Mac", version: "")
    }
}

struct PushRequest: Encodable {
    var token: String?
    var env: String
    var topic: String

    enum CodingKeys: String, CodingKey {
        case token, env, topic
    }

    /// Written by hand because a missing token must be sent as null ("stop"), and Swift would leave it out.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(token, forKey: .token)
        try c.encode(env, forKey: .env)
        try c.encode(topic, forKey: .topic)
    }
}

struct SeenRequest: Encodable {
    var channelId: String
    var ts: Double
}

struct SendRequest: Encodable {
    var text: String
}

struct PermissionRequest: Encodable {
    var messageId: String
    var decision: String
}
