import XCTest

/// A run through the whole app against a Harmonia with canned teammates (Tests/stub-mac.sh): pair, read, get notified,
/// look at the settings. It photographs every screen; the workflow keeps the pictures as the artifact ios-screenshots.
/// Skipped when no such Harmonia is given (HARMONIA_MAC, HARMONIA_PHONE_ADDRESS).
@MainActor
final class SampleTests: XCTestCase {
  private let app = XCUIApplication()
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  private var mac = ""

  func testPairAndChat() async throws {
    let environment = ProcessInfo.processInfo.environment
    guard let mac = environment["HARMONIA_MAC"], let address = environment["HARMONIA_PHONE_ADDRESS"] else {
      throw XCTSkip("No Harmonia to pair with: see Tests/stub-mac.sh")
    }
    self.mac = mac
    continueAfterFailure = false

    app.launch()
    let typeAddress = app.buttons["type-address"]
    XCTAssertTrue(typeAddress.waitForExistence(timeout: 60), "The welcome screen didn't come up")
    pause(2)
    photograph("1 welcome")

    typeAddress.tap()
    let addressField = app.textFields["address"]
    XCTAssertTrue(addressField.waitForExistence(timeout: 10))
    addressField.tap()
    addressField.typeText(address)
    let codeField = app.textFields["code"]
    codeField.tap()
    codeField.typeText("WRNGCDEX")
    app.buttons["pair"].tap()
    XCTAssertTrue(app.staticTexts["problem"].waitForExistence(timeout: 20), "A wrong code should be refused")
    photograph("2 wrong code")

    codeField.tap()
    codeField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12))
    codeField.typeText(try await pairingCode())
    photograph("3 pairing")
    app.buttons["pair"].tap()

    // iOS asks about notifications once the phone is paired.
    let allow = springboard.alerts.buttons["Allow"]
    if allow.waitForExistence(timeout: 20) {
      photograph("4 notifications question")
      allow.tap()
    }

    XCTAssertTrue(onPage("dark-mode").waitForExistence(timeout: 60), "The page didn't come up")
    pause(3)
    photograph("5 chat")

    let channels = try await channelIds()
    app.open(try XCTUnwrap(URL(string: "harmonia://channel/\(try XCTUnwrap(channels["dark-mode"]))")))
    pause(4)
    photograph("6 conversation")

    // The composer above the keyboard.
    let composer = app.webViews.textViews.firstMatch
    if composer.waitForExistence(timeout: 10) {
      composer.tap()
      pause(2)
      photograph("7 keyboard")
      composer.typeText("Hello from the phone")
      pause(1)
      photograph("8 typed")
    }

    // A teammate asks for permission in another channel, so the page notifies.
    let other = try XCTUnwrap(channels.first { $0.key != "dark-mode" })
    try await post("/api/channels/\(other.value)/messages", ["text": "@Leo please check the build\nstub-permission"])
    let banner = springboard.otherElements["NotificationShortLookView"]
    XCTAssertTrue(banner.waitForExistence(timeout: 40), "No notification for a teammate's question in another channel")
    photograph("9 notification")
    banner.tap()
    pause(4)
    photograph("10 the notification's channel")

    app.open(try XCTUnwrap(URL(string: "harmonia://settings")))
    XCTAssertTrue(app.buttons["Unpair this phone"].waitForExistence(timeout: 10), "The settings sheet didn't open")
    pause(2)
    photograph("11 settings")
    app.buttons["Done"].tap()

    XCUIDevice.shared.press(.home)
    pause(2)
    photograph("12 home screen")
  }

  // MARK: Helpers

  private func onPage(_ text: String) -> XCUIElement {
    app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  private func pause(_ seconds: TimeInterval) {
    _ = XCTWaiter.wait(for: [XCTestExpectation(description: "a moment for the screen to settle")], timeout: seconds)
  }

  private func photograph(_ name: String) {
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    picture.name = name
    picture.lifetime = .keepAlways
    add(picture)
  }

  // What someone at the Mac does: the page's own requests, to the Mac's own address.

  private func pairingCode() async throws -> String {
    let answer = try await post("/api/mobile/pair/start", [:])
    let pairing = try XCTUnwrap(answer["pairing"] as? [String: Any], "No pairing code: \(answer)")
    return try XCTUnwrap(pairing["code"] as? String)
  }

  /// Channel name → id.
  private func channelIds() async throws -> [String: String] {
    let (data, _) = try await URLSession.shared.data(from: XCTUnwrap(URL(string: "\(mac)/api/state")))
    let state = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    var ids: [String: String] = [:]
    for channel in state["channels"] as? [[String: Any]] ?? [] {
      if let name = channel["name"] as? String, let id = channel["id"] as? String, channel["dm"] == nil { ids[name] = id }
    }
    return ids
  }

  @discardableResult
  private func post(_ path: String, _ body: [String: Any]) async throws -> [String: Any] {
    var request = URLRequest(url: try XCTUnwrap(URL(string: mac + path)))
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(mac, forHTTPHeaderField: "Origin")
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (data, response) = try await URLSession.shared.data(for: request)
    XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200, "\(path): \(String(decoding: data, as: UTF8.self))")
    return (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
  }
}
