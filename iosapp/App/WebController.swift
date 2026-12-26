import Combine
import HarmoniaKit
import UIKit
import WebKit

/// The page on the Mac: the same one the Mac app shows. Loads it once the Mac answers, keeps an eye on whether it still
/// does, and passes on what the page and the phone have to tell each other.
@MainActor
final class WebController: NSObject, ObservableObject {
  enum Page { case none, loading, shown }

  @Published private(set) var page = Page.none
  /// False once the Mac has stopped answering. Starts true: opening the app shouldn't flash a warning.
  @Published private(set) var reachable = true
  /// The Mac says it doesn't know this phone: it was removed there.
  @Published private(set) var removed = false

  let view: WKWebView
  let link: ServerLink
  /// Where the Mac is right now: the address it was paired at, or another of its addresses (Tailscale, away from home).
  /// Not remembered: the page keeps pins and the theme per address, so each start tries the usual one first.
  private(set) var address: URL
  private var missed = 0
  private var active = true
  private var watch: Task<Void, Never>?
  private var opening: Task<Void, Never>?
  private var titleObservation: NSKeyValueObservation?
  private var downloads: [ObjectIdentifier: URL] = [:]

  init(link: ServerLink) {
    self.link = link
    address = link.url
    view = ChatWebView(frame: .zero, configuration: Self.configuration())
    super.init()

    let messages = MessageRelay(target: self)
    view.configuration.userContentController.add(messages, name: WebBridge.notifyHandler)
    view.configuration.userContentController.add(messages, name: "harmonia")
    view.navigationDelegate = self
    view.uiDelegate = self
    view.allowsBackForwardNavigationGestures = false
    view.allowsLinkPreview = false // a long press opens the page's own menus
    // The page is a whole app with its own scrolling lists, and it keeps clear of the notch and the home bar by itself.
    view.scrollView.bounces = false
    view.scrollView.contentInsetAdjustmentBehavior = .never
    view.isOpaque = false // no white flash in dark mode before the first paint
    view.backgroundColor = UIColor(named: "LaunchBackground")
    view.scrollView.backgroundColor = UIColor(named: "LaunchBackground")
    #if DEBUG
      view.isInspectable = true
    #endif
    titleObservation = view.observe(\.title, options: [.new]) { [weak self] _, _ in
      Task { @MainActor [weak self] in self?.titleChanged() }
    }
    startWatching()
  }

  static func configuration() -> WKWebViewConfiguration {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()
    config.allowsInlineMediaPlayback = true
    let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    let native = "window.HarmoniaNative = { platform: \"ios\", version: \"\(version)\" };"
    for script in [native, WebBridge.notificationPolyfill] {
      config.userContentController.addUserScript(
        WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    return config
  }

  /// Not this phone's Mac any more: another one took its place, or none.
  func close() {
    watch?.cancel()
    opening?.cancel()
    titleObservation = nil
    view.stopLoading()
    view.configuration.userContentController.removeAllScriptMessageHandlers()
  }

  // MARK: Is the Mac there?

  /// Looks for the Mac now, and then every few seconds while it's gone, or now and then while it's there.
  func startWatching() {
    watch?.cancel()
    watch = Task { [weak self] in
      while !Task.isCancelled {
        guard let pause = await self?.look() else { return }
        try? await Task.sleep(nanoseconds: UInt64(pause * 1_000_000_000))
      }
    }
  }

  /// The button on "can't reach your Mac".
  func tryAgain() { startWatching() }

  /// One look at the Mac. Returns how many seconds to wait before the next.
  private func look() async -> Double {
    var answering = await HarmoniaClient.firstAnswering([address], token: link.token)
    if answering == nil {
      let others = ([link.url] + LinkStore.addresses).filter { $0 != address }
      answering = await HarmoniaClient.firstAnswering(others, token: link.token)
    }
    if Task.isCancelled { return 0 }
    guard let url = answering else {
      missed += 1
      // One missed answer with the chat on screen is often the phone's Wi-Fi waking up.
      if page != .shown || missed > 1 { reachable = false }
      return page == .shown && missed == 1 ? 1 : 3
    }
    missed = 0
    reachable = true
    if url != address {
      address = url
      page = .none
    }
    if page == .none && !removed { await load() }
    return page == .shown ? 15 : 3
  }

  private func load() async {
    page = .loading
    if let cookie = Self.cookie(token: link.token, for: address) {
      await view.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
    }
    view.load(URLRequest(url: address, timeoutInterval: 15))
  }

  func reload() {
    page = .none
    removed = false
    startWatching()
  }

  /// This phone's key, for the page. Scripts can't read it, and other sites' pages can't use it.
  static func cookie(token: String, for address: URL) -> HTTPCookie? {
    var properties: [HTTPCookiePropertyKey: Any] = [
      .name: "harmonia_device",
      .value: token,
      .domain: address.host ?? "",
      .path: "/",
      .expires: Date(timeIntervalSinceNow: 365 * 24 * 60 * 60),
      .sameSitePolicy: HTTPCookieStringPolicy.sameSiteStrict.rawValue,
      HTTPCookiePropertyKey("HttpOnly"): "TRUE",
    ]
    if address.scheme == "https" { properties[.secure] = "TRUE" }
    return HTTPCookie(properties: properties)
  }

  /// The Mac refused this phone's key.
  func markRemoved() { removed = true }

  // MARK: The phone tells the page

  /// The page notifies only when you're not looking. Its WebSocket says the same to the Mac, which sends pushes then.
  func setActive(_ active: Bool) {
    self.active = active
    if active { focus() }
    tellActive()
    if active {
      startWatching()
    } else {
      watch?.cancel()
    }
  }

  /// Gives the page the focus. The page asks document.hasFocus() whether you're looking at it, and a web view says no
  /// until the first tap: the open channel would count as unread and notify you about what's on your screen. Without a
  /// text field in focus this brings up no keyboard.
  func focus() {
    guard active, view.window != nil, view.window?.rootViewController?.presentedViewController == nil else { return }
    view.becomeFirstResponder()
  }

  private func tellActive() {
    view.evaluateJavaScript(WebBridge.activeScript(active))
    view.evaluateJavaScript("window.TeamApp && window.TeamApp.active && window.TeamApp.active(\(active))")
  }

  /// Opens a channel in the page, once the page is far enough: at a cold start from a notification it isn't even loaded.
  func openChannel(_ id: String) {
    guard let script = WebBridge.openChannelScript(id) else { return }
    opening?.cancel()
    opening = Task { [weak self] in
      // Two minutes, so a Mac that wakes up slowly still opens the right channel.
      for _ in 0..<400 {
        guard let self, !Task.isCancelled else { return }
        // The page opens your last channel by itself when it starts; opening one before that would be undone.
        let ready = "!!(window.TeamApp && window.TeamApp.currentChannel && window.TeamApp.currentChannel())"
        if self.page == .shown, (try? await self.view.evaluateJavaScript(ready)) as? Bool == true {
          _ = try? await self.view.evaluateJavaScript("\(script); true")
          return
        }
        try? await Task.sleep(nanoseconds: 300_000_000)
      }
    }
  }

  /// "(3) Harmonia" → a 3 on the app's icon.
  private func titleChanged() {
    // Before the page is up its title says nothing about what you've read.
    guard page == .shown else { return }
    Notifier.shared.setBadge(Int(WebBridge.badge(inTitle: view.title ?? "") ?? "") ?? 0)
  }

  // MARK: Links

  private func isMac(_ url: URL) -> Bool {
    url.host == address.host && url.port == address.port
  }

  /// The Mac's own pages (a job's transcript in a window of its own) open over the chat, everything else in the browser.
  private func open(_ url: URL) {
    if isMac(url) {
      let page = UINavigationController(rootViewController: MacPageController(url: url))
      presenter?.present(page, animated: true)
    } else {
      UIApplication.shared.open(url)
    }
  }

  private var presenter: UIViewController? {
    var top = view.window?.rootViewController
    while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
    return top
  }
}

/// Without the bar iOS puts on the keyboard to step through a form (‹ › and Done): a chat has one field, and the bar
/// takes the room of two messages. A tap on the chat puts the keyboard away.
private final class ChatWebView: WKWebView {
  override var inputAccessoryView: UIView? { nil }
}

/// WKUserContentController keeps its handlers alive for good, so it gets this instead of the controller itself.
private final class MessageRelay: NSObject, WKScriptMessageHandler {
  weak var target: WebController?
  init(target: WebController) { self.target = target }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    target?.received(message.name, message.body as? [String: Any] ?? [:])
  }
}

extension WebController {
  /// The page tells the phone: a notification, or a tap on what opens the app's own settings.
  func received(_ name: String, _ body: [String: Any]) {
    if name == WebBridge.notifyHandler {
      Notifier.shared.show(body)
    } else if body["type"] as? String == "settings" {
      AppModel.shared.settingsShown = true
    }
  }
}

// The async forms of the delegate methods, because their exact signatures don't change between SDKs.

extension WebController: WKNavigationDelegate {
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
    if action.shouldPerformDownload { return .download }
    // Links to anything but the Mac's own pages open in the browser.
    if let url = action.request.url, action.navigationType == .linkActivated, !isMac(url) {
      open(url)
      return .cancel
    }
    return .allow
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
    guard let http = response.response as? HTTPURLResponse else { return .allow }
    if response.isForMainFrame && http.statusCode == 401 {
      removed = true
      page = .none
      return .cancel
    }
    let disposition = http.value(forHTTPHeaderField: "Content-Disposition") ?? ""
    return disposition.lowercased().hasPrefix("attachment") || !response.canShowMIMEType ? .download : .allow
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    page = .shown
    focus()
    tellActive()
    // The title changes once the page has asked the Mac what's unread. If nothing is, it stays as it is, so look anyway.
    Task { [weak self] in
      try? await Task.sleep(nanoseconds: 5_000_000_000)
      self?.titleChanged()
    }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    loadFailed(error)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    loadFailed(error)
  }

  private func loadFailed(_ error: Error) {
    let error = error as NSError
    // Not failures: a load replaced by another, and one that became a download (WebKit's "frame load interrupted").
    if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
    if error.domain == "WebKitErrorDomain" && error.code == 102 { return }
    page = .none
    reachable = false
  }

  /// iOS ends a web view's process when memory is short, usually in the background. The page comes back as it was: it
  /// keeps its place in its own storage.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    page = .none
    if active { startWatching() }
  }
}

extension WebController: WKUIDelegate {
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let url = action.request.url { open(url) }
    return nil
  }

  func webView(
    _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo
  ) async {
    _ = await ask(message, cancel: false)
  }

  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo
  ) async -> Bool {
    await ask(message, cancel: true)
  }

  private func ask(_ message: String, cancel: Bool) async -> Bool {
    guard let presenter else { return false }
    return await withCheckedContinuation { answer in
      let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
      if cancel { alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in answer.resume(returning: false) }) }
      alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in answer.resume(returning: true) })
      presenter.present(alert, animated: true)
    }
  }
}

// A file attached to a message that isn't a picture: saved to a temporary place, then handed to the share sheet (Save to
// Files, open in another app).
extension WebController: WKDownloadDelegate {
  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
    download.delegate = self
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = self
  }

  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
    // A folder of its own per download: WebKit refuses to write over a file.
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let file = folder.appendingPathComponent((suggestedFilename as NSString).lastPathComponent)
    downloads[ObjectIdentifier(download)] = file
    return file
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
    let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
    // On an iPad the sheet is a popover and has to point at something.
    share.popoverPresentationController?.sourceView = view
    share.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
    presenter?.present(share, animated: true)
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    downloads.removeValue(forKey: ObjectIdentifier(download))
    Task { _ = await ask("The file couldn't be downloaded: \(error.localizedDescription)", cancel: false) }
  }
}

/// One of the Mac's other pages, over the chat, with a way back.
final class MacPageController: UIViewController {
  private let url: URL

  init(url: URL) {
    self.url = url
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { nil }

  override func loadView() {
    let page = WKWebView(frame: .zero, configuration: WebController.configuration())
    page.load(URLRequest(url: url))
    view = page
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      systemItem: .close, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
  }
}
