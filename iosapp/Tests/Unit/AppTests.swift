import HarmoniaKit
import Network
import UIKit
import UserNotifications
import WebKit
import XCTest

@testable import Harmonia

@MainActor
final class AppTests: XCTestCase {
  // MARK: Finding the Mac

  func testATypedAddressBecomesTheMacs() {
    XCTAssertEqual(macAddress(typed: "192.168.1.5")?.absoluteString, "http://192.168.1.5:4750")
    XCTAssertEqual(macAddress(typed: " my-mac.local:4775 ")?.absoluteString, "http://my-mac.local:4775")
    XCTAssertEqual(macAddress(typed: "HTTP://10.0.0.2:4750/some/page?x=1#y")?.absoluteString, "http://10.0.0.2:4750")
    XCTAssertEqual(macAddress(typed: "https://harmonia.example.com")?.absoluteString, "https://harmonia.example.com")
    for wrong in ["", "  ", "my mac", "ftp://10.0.0.2", "http://", "http://user:pass@10.0.0.2"] {
      XCTAssertNil(macAddress(typed: wrong), wrong)
    }
  }

  func testABonjourAddressLosesThePhonesInterface() {
    let port = NWEndpoint.Port(rawValue: 4750)!
    XCTAssertEqual(MacBrowser.url(of: .hostPort(host: "192.168.1.5%en0", port: port))?.absoluteString, "http://192.168.1.5:4750")
    XCTAssertEqual(MacBrowser.url(of: .hostPort(host: "10.0.0.2", port: port))?.absoluteString, "http://10.0.0.2:4750")
    XCTAssertNil(MacBrowser.url(of: nil))
  }

  // MARK: The web view

  private let link = ServerLink(
    url: URL(string: "http://192.168.1.5:4750")!, token: "hmp_secret", serverName: "Alex's MacBook", user: "Alex", deviceId: "0a1b2c3d")

  func testTheCookieIsForTheMacAndNobodyElse() throws {
    let cookie = try XCTUnwrap(WebController.cookie(token: "hmp_secret", for: link.url))
    XCTAssertEqual(cookie.name, "harmonia_device")
    XCTAssertEqual(cookie.value, "hmp_secret")
    XCTAssertEqual(cookie.domain, "192.168.1.5")
    XCTAssertTrue(cookie.isHTTPOnly)
    XCTAssertFalse(cookie.isSecure)
    XCTAssertEqual(cookie.sameSitePolicy, .sameSiteStrict)
    let tunnel = try XCTUnwrap(URL(string: "https://harmonia.example.com"))
    XCTAssertEqual(WebController.cookie(token: "hmp_secret", for: tunnel)?.isSecure, true)
  }

  /// WebKit asks an object whether it has a delegate method, by name. One whose Swift signature is slightly off compiles
  /// and is never called: links would open inside the app, and the page's questions would answer themselves.
  func testWebKitFindsTheDelegateMethods() {
    let web = WebController(link: link)
    defer { web.close() }
    for name in [
      "webView:decidePolicyForNavigationAction:decisionHandler:", "webView:decidePolicyForNavigationResponse:decisionHandler:",
      "webView:didFinishNavigation:", "webView:didFailProvisionalNavigation:withError:", "webViewWebContentProcessDidTerminate:",
      "webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:",
      "webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:",
      "webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:",
      "webView:navigationResponse:didBecomeDownload:", "download:decideDestinationUsingResponse:suggestedFilename:completionHandler:",
      "downloadDidFinish:",
    ] {
      XCTAssertTrue(web.responds(to: NSSelectorFromString(name)), name)
    }
    for name in [
      "userNotificationCenter:willPresentNotification:withCompletionHandler:",
      "userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:",
    ] {
      XCTAssertTrue(Notifier.shared.responds(to: NSSelectorFromString(name)), name)
    }
  }

  /// The page takes document.hasFocus() for "you're looking at this": without it the open channel would notify.
  func testThePageHasTheFocusWithoutATap() async throws {
    let web = WebController(link: link)
    defer { web.close() }
    let window = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first, "The app has no window")
    web.view.frame = window.bounds
    window.addSubview(web.view)
    defer { web.view.removeFromSuperview() }
    web.view.loadHTMLString("<title>(2) Harmonia</title><input>", baseURL: link.url)
    for _ in 0..<100 {
      if web.page == .shown { break }
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    XCTAssertEqual(web.page, .shown)
    var focused = false
    for _ in 0..<30 {
      focused = try await web.view.evaluateJavaScript("document.hasFocus()") as? Bool ?? false
      if focused { break }
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    XCTAssertTrue(focused)
    // What the page finds of the app around it.
    let platform = try await web.view.evaluateJavaScript("window.HarmoniaNative.platform + ' ' + window.Notification.permission") as? String
    XCTAssertEqual(platform, "ios granted")
  }

  // MARK: What both apps share (WebBridge)

  func testThePagesNotificationBecomesTheSystems() {
    let content = WebBridge.notificationContent(from: ["title": "🦁 Leo · #launch", "body": "Done.", "channel": "c1", "urgent": false])
    XCTAssertEqual(content.title, "🦁 Leo · #launch")
    XCTAssertEqual(content.body, "Done.")
    XCTAssertEqual(content.threadIdentifier, "c1")
    XCTAssertEqual(WebBridge.channel(of: content), "c1")
    XCTAssertEqual(WebBridge.notificationContent(from: [:]).title, "Harmonia")
  }

  func testTheBadgeIsTheCountInThePagesTitle() {
    XCTAssertEqual(WebBridge.badge(inTitle: "(3) Harmonia"), "3")
    XCTAssertEqual(WebBridge.badge(inTitle: "(12) Harmonia"), "12")
    XCTAssertNil(WebBridge.badge(inTitle: "Harmonia"))
    XCTAssertNil(WebBridge.badge(inTitle: "Harmonia (3)"))
  }

  func testOnlyAChannelsIdGetsIntoTheScript() {
    XCTAssertEqual(WebBridge.openChannelScript("a-1_b"), "window.TeamApp && window.TeamApp.openChannel('a-1_b')")
    XCTAssertNil(WebBridge.openChannelScript("a'); alert('x"))
    XCTAssertNil(WebBridge.openChannelScript(""))
  }

  // MARK: Notifications

  func testABuildFromXcodeUsesApplesSandbox() {
    let profile = "\u{1}junk<key>aps-environment</key>\n\t\t<string>development</string>junk"
    XCTAssertEqual(PushRegistration.environment(inProfile: Data(profile.utf8)), "sandbox")
    XCTAssertEqual(PushRegistration.environment(inProfile: Data(profile.replacingOccurrences(of: "development", with: "production").utf8)), "production")
    XCTAssertEqual(PushRegistration.environment(inProfile: Data()), "production")
  }

  func testAWaitingItemsNotificationCanBeAnswered() {
    var item = Summary.Waiting(
      id: "m1", channelId: "c1", channel: "#launch", kind: .permission, agentId: "leo", agent: "Leo", avatar: "🦁", text: "wants to use Bash", ts: 0)
    var content = BackgroundRefresh.notification(for: item)
    XCTAssertEqual(content.title, "🦁 Leo needs your OK · #launch")
    XCTAssertEqual(content.categoryIdentifier, "PERMISSION")
    XCTAssertEqual(content.userInfo["message"] as? String, "m1")
    XCTAssertEqual(WebBridge.channel(of: content), "c1")

    item.text = "wants to use Bash: rm -rf build && …"
    content = BackgroundRefresh.notification(for: item)
    XCTAssertEqual(content.categoryIdentifier, "PERMISSION_LONG", "Nobody should allow a command they can't see all of")
  }
}
