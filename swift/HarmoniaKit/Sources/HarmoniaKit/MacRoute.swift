import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Asks the paired Mac at whichever of its addresses answers. The phone leaves the Wi-Fi and the Mac is only reachable
/// through Tailscale; the app notices when it's opened, but a widget has to find out by itself.
public struct MacRoute {
    let link: ServerLink
    let storage: LinkStorage
    let session: URLSession

    public init(link: ServerLink) {
        self.init(link: link, storage: LinkStore.storage)
    }

    init(link: ServerLink, storage: LinkStorage, session: URLSession = .shared) {
        self.link = link
        self.storage = storage
        self.session = session
    }

    /// Puts a question to the Mac, first where it answered last. What the Mac itself says, an error included, is the
    /// answer; only silence makes it try the other addresses.
    public func ask<Answer>(_ question: (HarmoniaClient) async throws -> Answer) async throws -> Answer {
        let known = [link.url] + storage.addresses.filter { $0 != link.url }
        // A route from before that isn't one of the Mac's addresses any more is no place to send the token.
        let first = storage.route.flatMap { known.contains($0) ? $0 : nil } ?? link.url
        let others = known.filter { $0 != first }

        var client = client(at: first)
        // A widget has little time, and some of it is for the other addresses.
        if !others.isEmpty { client.timeout = 5 }
        do {
            return try await question(client)
        } catch let silence as HarmoniaError where silence.isUnreachable && !others.isEmpty {
            guard let found = await HarmoniaClient.firstAnswering(others, token: link.token, session: session) else { throw silence }
            storage.route = found == link.url ? nil : found
            return try await question(self.client(at: found))
        }
    }

    private func client(at url: URL) -> HarmoniaClient {
        var link = link
        link.url = url
        return HarmoniaClient(link: link, session: session)
    }
}
