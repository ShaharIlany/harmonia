import Foundation

/// What the QR code on the Mac holds: `harmonia://pair?c=<code>&n=<Mac name>&u=<url>&u=<url>…`, with every address the
/// phone might reach the Mac at, the local network first.
public struct PairingLink: Equatable, Sendable {
    /// 8 characters, upper case, without the dashes or spaces a person may have typed.
    public var code: String
    public var name: String
    public var urls: [URL]

    /// Nil when the link isn't a pairing link, or holds no usable code or address.
    public init?(url: URL) {
        guard url.scheme?.lowercased() == "harmonia", url.host?.lowercased() == "pair",
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        // JavaScript's URLSearchParams writes a space as "+", which URLComponents would keep as a plus. A real plus
        // arrives as %2B, so this can't change one.
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%20")
        let items = parts.queryItems ?? []
        guard let code = PairingLink.code(items.first { $0.name == "c" }?.value ?? "") else { return nil }

        var urls: [URL] = []
        for item in items where item.name == "u" {
            guard let address = PairingLink.address(item.value ?? ""), !urls.contains(address) else { continue }
            urls.append(address)
        }
        guard !urls.isEmpty else { return nil }

        let name = (items.first { $0.name == "n" }?.value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        self.code = code
        self.name = name.isEmpty ? "Mac" : name
        self.urls = urls
    }

    /// The code as the Mac compares it, or nil if it can't be one. Also for a code typed by hand.
    public static func code(_ typed: String) -> String? {
        let code = typed.uppercased().filter { $0 != "-" && !$0.isWhitespace }
        // No I, O, 0 or 1: they are left out of the codes because they look alike.
        let letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        guard code.count == 8, code.allSatisfy({ letters.contains($0) }) else { return nil }
        return code
    }

    /// Only a web address with a host: whatever else a QR code holds must not become the place the token is sent to.
    static func address(_ text: String) -> URL? {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return nil }
        return url
    }
}
