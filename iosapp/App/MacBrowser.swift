import Combine
import Foundation
import Network

/// The Macs on this Wi-Fi with phone access on: they announce themselves as _harmonia._tcp (phones.ts).
final class MacBrowser: ObservableObject {
  struct Found: Identifiable, Equatable {
    /// The Mac's name, unique on the network: Bonjour adds a number to the second of two.
    var id: String { name }
    let name: String
    let endpoint: NWEndpoint
  }

  @Published private(set) var macs: [Found] = []
  /// iOS was told to keep this app off the local network (Settings, Privacy & Security, Local Network).
  @Published private(set) var denied = false
  private var browser: NWBrowser?

  func start() {
    guard browser == nil else { return }
    let browser = NWBrowser(for: .bonjour(type: "_harmonia._tcp", domain: nil), using: NWParameters())
    browser.browseResultsChangedHandler = { [weak self] results, _ in
      self?.macs = results.compactMap { result in
        guard case .service(let name, _, _, _) = result.endpoint else { return nil }
        return Found(name: name, endpoint: result.endpoint)
      }.sorted { $0.name < $1.name }
    }
    browser.stateUpdateHandler = { [weak self] state in
      if case .waiting(let error) = state, case .dns(let code) = error {
        self?.denied = code == -65570 // kDNSServiceErr_PolicyDenied
      } else {
        self?.denied = false
      }
    }
    browser.start(queue: .main)
    self.browser = browser
  }

  func stop() {
    browser?.cancel()
    browser = nil
  }

  /// Where that Mac is, as a web address. Bonjour gives a name; connecting to it is how the Network framework tells the
  /// address behind it.
  static func address(of mac: Found) async -> URL? {
    let parameters = NWParameters.tcp
    // The Mac listens on IPv4 (0.0.0.0). An IPv6 one would come with a network interface in it, which a URL can't hold.
    if let ip = parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options { ip.version = .v4 }
    let connection = NWConnection(to: mac.endpoint, using: parameters)
    let address: URL? = await withCheckedContinuation { continuation in
      let answer = Once(continuation)
      connection.stateUpdateHandler = { state in
        switch state {
        case .ready: answer.give(MacBrowser.url(of: connection.currentPath?.remoteEndpoint))
        case .failed, .cancelled: answer.give(nil)
        default: break
        }
      }
      connection.start(queue: .main)
      DispatchQueue.main.asyncAfter(deadline: .now() + 6) { answer.give(nil) }
    }
    connection.cancel()
    return address
  }

  static func url(of endpoint: NWEndpoint?) -> URL? {
    guard case .hostPort(let host, let port)? = endpoint else { return nil }
    // "192.168.1.5%en0": the part after the % is the phone's own network interface.
    let name = "\(host)".split(separator: "%").first.map(String.init) ?? ""
    return URL(string: "http://\(name):\(port.rawValue)")
  }
}

/// A continuation that takes the first answer and ignores the rest. Only used on the main queue, one thing at a time.
private final class Once: @unchecked Sendable {
  private var continuation: CheckedContinuation<URL?, Never>?
  init(_ continuation: CheckedContinuation<URL?, Never>) { self.continuation = continuation }

  func give(_ url: URL?) {
    continuation?.resume(returning: url)
    continuation = nil
  }
}
