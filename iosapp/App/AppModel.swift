import HarmoniaKit
import SwiftUI
import WebKit
import WidgetKit

/// Which Mac this phone is paired with, and what's on screen.
@MainActor
final class AppModel: ObservableObject {
  static let shared = AppModel()

  /// A pairing someone asked for: a scanned code, or a harmonia://pair link opened from the Camera.
  struct Offer: Identifiable {
    let id = UUID()
    let link: PairingLink
    /// Scanned in the app, so there's nothing left to ask. A link from outside is asked about first: any page can hold one.
    let confirmed: Bool
  }

  @Published private(set) var link: ServerLink?
  @Published private(set) var web: WebController?
  @Published var settingsShown = false
  @Published var offer: Offer?

  private init() {
    loadLink()
  }

  /// The Keychain is closed until the phone is unlocked once after a restart, and iOS may start the app before that.
  private func loadLink() {
    guard link == nil, let saved = LinkStore.load() else { return }
    show(saved)
  }

  private func show(_ link: ServerLink) {
    web?.close()
    self.link = link
    web = WebController(link: link)
  }

  // MARK: Pairing

  func paired(_ new: ServerLink, addresses: [URL]) {
    LinkStore.save(new)
    Addresses.save(addresses)
    offer = nil
    show(new)
    WidgetCenter.shared.reloadAllTimelines()
    Task { await Notifier.shared.askAndRegister() }
  }

  /// The same Mac, at another of its addresses (it's reached through Tailscale now, say).
  func moved(to url: URL) {
    guard var link else { return }
    link.url = url
    LinkStore.save(link)
    self.link = link
    WidgetCenter.shared.reloadAllTimelines()
  }

  func unpair() async {
    if let link { await Notifier.shared.forget(link) }
    settingsShown = false
    LinkStore.clear()
    Addresses.clear()
    web?.close()
    web = nil
    link = nil
    // The page's storage and the cookie with this phone's key.
    await WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    WidgetCenter.shared.reloadAllTimelines()
  }

  // MARK: Links

  /// harmonia://pair?… (the Mac's QR code), harmonia://channel/<id> (the widgets) and harmonia://settings.
  func open(_ url: URL) {
    guard url.scheme?.lowercased() == "harmonia" else { return }
    switch url.host?.lowercased() {
    case "pair":
      if let link = PairingLink(url: url) { offer = Offer(link: link, confirmed: false) }
    case "channel":
      openChannel(url.lastPathComponent)
    case "settings":
      if link != nil { settingsShown = true }
    default:
      break
    }
  }

  func openChannel(_ id: String) {
    loadLink()
    settingsShown = false
    web?.openChannel(id)
  }

  // MARK: In front, or not

  func phaseChanged(to phase: ScenePhase) {
    switch phase {
    case .active:
      loadLink()
      web?.setActive(true)
      Task { await Notifier.shared.refresh() }
    case .inactive:
      break // the app switcher, or Control Center over the app: you're still here
    case .background:
      web?.setActive(false)
      BackgroundRefresh.wentToBackground()
    @unknown default:
      break
    }
  }
}

/// Every address the Mac had when this phone paired (the Wi-Fi, Tailscale), so the app finds it from elsewhere too.
enum Addresses {
  private static let key = "harmonia.addresses"

  static func save(_ urls: [URL]) {
    UserDefaults.standard.set(urls.map(\.absoluteString), forKey: key)
  }

  static func others(than url: URL) -> [URL] {
    (UserDefaults.standard.stringArray(forKey: key) ?? []).compactMap { URL(string: $0) }.filter { $0 != url }
  }

  static func clear() { UserDefaults.standard.removeObject(forKey: key) }

  /// What someone typed as an address: "192.168.1.5", "my-mac.local:4750", "http://100.64.0.2:4750".
  static func typed(_ text: String) -> URL? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !text.contains(where: \.isWhitespace) else { return nil }
    let full = text.contains("://") ? text : "http://\(text)"
    guard var parts = URLComponents(string: full), let scheme = parts.scheme?.lowercased(), scheme == "http" || scheme == "https",
      let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil
    else { return nil }
    parts.scheme = scheme
    // The phone port's default (settings.json's mobilePort). An https address is the tunnel, on the usual port.
    if parts.port == nil && scheme == "http" { parts.port = 4750 }
    parts.path = ""
    parts.query = nil
    parts.fragment = nil
    return parts.url
  }

  /// The first of these addresses where a Harmonia answers. `token`: this phone's key, once it's paired.
  static func firstAnswering(_ urls: [URL], token: String? = nil) async -> URL? {
    await withTaskGroup(of: URL?.self) { group in
      for url in urls {
        group.addTask { await answers(url, token: token) ? url : nil }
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

  private static func answers(_ url: URL, token: String?) async -> Bool {
    // The tunnel is open to the whole internet, so there even "hello" is only for a paired phone.
    guard url.scheme == "https", let token else { return (try? await HarmoniaClient.hello(url)) != nil }
    var request = URLRequest(url: url.appendingPathComponent("mobile/hello"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6)
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.httpShouldHandleCookies = false
    guard let (data, _) = try? await URLSession.shared.data(for: request) else { return false }
    return (try? JSONDecoder().decode(Hello.self, from: data))?.app == "harmonia"
  }
}
