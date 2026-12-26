import Foundation
#if os(iOS)
import Security
#endif

/// This phone's pairing: where the Mac is, and the secret that proves who is asking.
public struct ServerLink: Codable, Equatable, Sendable {
    public var url: URL
    public var token: String
    /// The Mac's name.
    public var serverName: String
    /// What the teammates call the person who paired this phone.
    public var user: String
    public var deviceId: String

    public init(url: URL, token: String, serverName: String, user: String, deviceId: String) {
        self.url = url
        self.token = token
        self.serverName = serverName
        self.user = user
        self.deviceId = deviceId
    }
}

/// Where the pairing is kept, for the app and its widgets alike. The token is in the Keychain; the rest is in the app
/// group's UserDefaults, which a widget can read at once. Both are shared through the app group: on iOS the group's
/// name is also a Keychain access group, so no separate keychain-sharing entitlement is needed.
public enum LinkStore {
    /// The app group, from the Info.plist (a developer can build with their own), else the usual one.
    public static var appGroup: String {
        let named = Bundle.main.object(forInfoDictionaryKey: "HarmoniaAppGroup") as? String ?? ""
        // A build setting that wasn't filled in stays "$(…)".
        return named.isEmpty || named.contains("$(") ? "group.local.harmonia.ios" : named
    }

    /// The pairing, or nil when this phone isn't paired, or was restarted and not unlocked since (the Keychain is
    /// still closed then; `isPaired` tells the two apart).
    public static func load() -> ServerLink? { storage.load() }
    public static func save(_ link: ServerLink) { storage.save(link) }
    public static func clear() { storage.clear() }

    /// Whether a pairing was saved, even if its token can't be read right now.
    public static var isPaired: Bool { storage.details() != nil }

    /// Every address the Mac had when this phone paired (the Wi-Fi, Tailscale). MacRoute tries them when the Mac doesn't
    /// answer at the link's own. Save the link first: a new pairing forgets the old one's addresses.
    public static var addresses: [URL] {
        get { storage.addresses }
        set { storage.addresses = newValue }
    }

    static var storage: LinkStorage {
        LinkStorage(defaults: UserDefaults(suiteName: appGroup) ?? .standard, vault: PlatformVault(accessGroup: appGroup))
    }
}

/// The parts of LinkStore that tests can fill in with their own.
struct LinkStorage {
    var defaults: UserDefaults
    var vault: TokenVault

    /// What isn't secret about a link.
    struct Details: Codable {
        var url: URL
        var serverName: String
        var user: String
        var deviceId: String
    }

    static let key = "harmonia.link"

    private static let addressesKey = "harmonia.addresses"
    private static let routeKey = "harmonia.route"

    var addresses: [URL] {
        get { (defaults.stringArray(forKey: Self.addressesKey) ?? []).compactMap(URL.init(string:)) }
        nonmutating set { defaults.set(newValue.map(\.absoluteString), forKey: Self.addressesKey) }
    }

    /// The address that answered last, when it wasn't the link's own. Kept apart from the link, because the app's page
    /// keeps pins and mutes per address: a widget that refreshed away from home must not move the app too.
    var route: URL? {
        get { defaults.string(forKey: Self.routeKey).flatMap(URL.init(string:)) }
        nonmutating set { defaults.set(newValue?.absoluteString, forKey: Self.routeKey) }
    }

    /// What belongs to one pairing only.
    private func forgetPairing() {
        WidgetCache(defaults: defaults).clear()
        defaults.removeObject(forKey: Self.addressesKey)
        defaults.removeObject(forKey: Self.routeKey)
    }

    func details() -> Details? {
        guard let data = defaults.data(forKey: Self.key) else { return nil }
        return try? JSONDecoder().decode(Details.self, from: data)
    }

    func load() -> ServerLink? {
        // The Keychain outlives a deleted app and UserDefaults doesn't, so a token alone is a leftover, not a pairing.
        guard let details = details(), let token = vault.read(), !token.isEmpty else { return nil }
        return ServerLink(url: details.url, token: token, serverName: details.serverName, user: details.user, deviceId: details.deviceId)
    }

    func save(_ link: ServerLink) {
        let details = Details(url: link.url, serverName: link.serverName, user: link.user, deviceId: link.deviceId)
        // Another Mac, or a new pairing: what the widgets kept from the old one must not show up again.
        if self.details()?.deviceId != link.deviceId { forgetPairing() }
        vault.write(link.token)
        defaults.set(try? JSONEncoder().encode(details), forKey: Self.key)
    }

    func clear() {
        vault.erase()
        defaults.removeObject(forKey: Self.key)
        forgetPairing()
    }
}

/// Keeps one secret.
protocol TokenVault {
    func read() -> String?
    func write(_ token: String)
    func erase()
}

#if os(iOS)
/// The Keychain item both the app and the widgets can read.
struct PlatformVault: TokenVault {
    var accessGroup: String

    func read() -> String? {
        if let token = find(shared: true) ?? find(shared: false) { return token }
        #if targetEnvironment(simulator)
        return simulatorDefaults?.string(forKey: Self.simulatorKey)
        #else
        return nil
        #endif
    }

    func write(_ token: String) {
        erase()
        if add(token, shared: true) { return }
        // The build has no app group (its signing dropped the entitlement): the app itself still works with an item of
        // its own, and only the widgets stay unpaired.
        if add(token, shared: false) { return }
        #if targetEnvironment(simulator)
        // An unsigned Simulator build has no entitlements at all, so the Keychain refuses every item. There the token
        // goes into the app group's UserDefaults, in the clear. Never on a real phone.
        simulatorDefaults?.set(token, forKey: Self.simulatorKey)
        #endif
    }

    func erase() {
        SecItemDelete(item(shared: true) as CFDictionary)
        SecItemDelete(item(shared: false) as CFDictionary)
        #if targetEnvironment(simulator)
        simulatorDefaults?.removeObject(forKey: Self.simulatorKey)
        #endif
    }

    private func item(shared: Bool) -> [String: Any] {
        var item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "Harmonia",
            kSecAttrAccount as String: "phone-token",
        ]
        if shared { item[kSecAttrAccessGroup as String] = accessGroup }
        return item
    }

    private func find(shared: Bool) -> String? {
        var query = item(shared: shared)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func add(_ token: String, shared: Bool) -> Bool {
        var new = item(shared: shared)
        new[kSecValueData as String] = Data(token.utf8)
        // Widgets refresh while the phone is locked, so "when unlocked" is too strict. "This device only" keeps the
        // token out of backups: it stands for this one phone.
        new[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(new as CFDictionary, nil) == errSecSuccess
    }

    #if targetEnvironment(simulator)
    private static let simulatorKey = "harmonia.simulator-token"
    private var simulatorDefaults: UserDefaults? { UserDefaults(suiteName: accessGroup) }
    #endif
}
#else
/// The Mac app compiles this file too, but it is the Mac: it has no pairing to keep. Nothing leaves memory here, so
/// that tests on a Mac never touch the real Keychain.
struct PlatformVault: TokenVault {
    private static var token: String?
    var accessGroup: String

    func read() -> String? { Self.token }
    func write(_ token: String) { Self.token = token }
    func erase() { Self.token = nil }
}
#endif
