import XCTest

/// A run through the whole app against a Harmonia with canned teammates (Tests/stub-mac.sh): pair, read, answer a
/// notification, come back from a push. It photographs every screen; the workflow keeps the pictures as the artifact
/// ios-screenshots. Skipped when no such Harmonia is given:
///   HARMONIA_MAC            its address on this computer, http://127.0.0.1:4776
///   HARMONIA_PHONE_ADDRESS  the address to type in the app, 127.0.0.1:4777
///   HARMONIA_PUSHBOX        a file whose contents Tests/courier.sh delivers as a push ("dark" turns dark mode on)
/// The tests build on each other and run in the order of their names: the first one pairs the phone.
@MainActor
final class SampleTests: XCTestCase {
  private let app = XCUIApplication()
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  private var mac = ""

  private func environment(_ name: String) throws -> String {
    guard let value = ProcessInfo.processInfo.environment[name] else {
      throw XCTSkip("No \(name): see Tests/stub-mac.sh")
    }
    return value
  }

  private func begin() throws {
    mac = try environment("HARMONIA_MAC")
  }

  func test1PairAndChat() async throws {
    try begin()
    let address = try environment("HARMONIA_PHONE_ADDRESS")
    app.launch()
    let typeAddress = app.buttons["type-address"]
    try require(typeAddress.waitForExistence(timeout: 60), "The welcome screen didn't come up")
    pause(3)
    photograph("01 welcome")

    typeAddress.tap()
    let addressField = app.textFields["address"]
    try require(addressField.waitForExistence(timeout: 10), "No field for the address")
    addressField.tap()
    addressField.typeText(address)
    let codeField = app.textFields["code"]
    codeField.tap()
    codeField.typeText("WRNGCDEX")
    app.buttons["pair"].tap()
    try require(app.staticTexts["problem"].waitForExistence(timeout: 20), "A code the Mac never gave should be refused")
    photograph("02 no code yet")

    codeField.tap()
    codeField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12))
    codeField.typeText(try await pairingCode())
    photograph("03 pairing")
    app.buttons["pair"].tap()

    // iOS asks about notifications once the phone is paired.
    let allow = springboard.alerts.buttons["Allow"]
    try require(allow.waitForExistence(timeout: 30), "Pairing should ask about notifications")
    photograph("04 notifications question")
    allow.tap()

    try require(onPage("dark-mode").waitForExistence(timeout: 60), "The page didn't come up")
    pause(4)
    photograph("05 chat")

    let design = try await channel("dark-mode")
    app.open(try link("channel/\(design)"))
    pause(4)
    photograph("06 conversation")

    // The composer sits on the keyboard.
    let composer = app.webViews.textViews.firstMatch
    try require(composer.waitForExistence(timeout: 10), "No composer in the page")
    composer.tap()
    pause(2)
    photograph("07 keyboard")
    composer.typeText("Looks good from my phone")
    pause(1)
    photograph("08 typed")

    app.open(try link("settings"))
    try require(app.buttons["Unpair this phone"].waitForExistence(timeout: 10), "The settings sheet didn't open")
    pause(3)
    photograph("09 settings")
    app.buttons["Done"].tap()
  }

  /// A teammate's job asks for permission in a channel that isn't on screen; Allow on the notification lets it go on.
  func test2AllowFromANotification() async throws {
    try begin()
    app.launch()
    try require(onPage("dark-mode").waitForExistence(timeout: 60), "The app should still be paired after a restart")
    let design = try await channel("dark-mode")
    app.open(try link("channel/\(design)"))
    pause(3)

    let other = try await channel("release-notes")
    try await post("/api/channels/\(other)/messages", ["text": "@Elliot start a job: check the build, stub-permission"])
    let banner = try notification("needs your OK", within: 60)
    photograph("10 permission notification")
    banner.press(forDuration: 1.5)
    let allow = springboard.buttons["Allow"]
    try require(allow.waitForExistence(timeout: 10), "The notification has no Allow button")
    photograph("11 allow or deny")
    allow.tap()

    var answer = try await permission(in: other)
    for _ in 0..<20 {
      if answer != "pending" { break }
      pause(1)
      answer = try await permission(in: other)
    }
    XCTAssertEqual(answer, "once", "The Mac didn't get the answer")
  }

  /// The app is closed when a push comes. Tapping it starts the app in the push's channel.
  func test3OpenFromAPush() async throws {
    try begin()
    let box = try environment("HARMONIA_PUSHBOX")
    app.terminate()
    XCUIDevice.shared.press(.home)
    pause(2)
    let target = try await channel("csv-export")
    try push("👨🏻‍🔬 Murphy needs you · #csv-export", "Is 500 the page size on production too?", channel: target, to: box)
    let banner = try notification("Murphy needs you", within: 40)
    photograph("12 push while the app is closed")
    banner.tap()
    try require(onPage("page size on production").waitForExistence(timeout: 60), "The push's channel didn't open")
    pause(3)
    photograph("13 the push's channel")

    XCUIDevice.shared.press(.home)
    pause(2)
    photograph("14 home screen")
  }

  /// The app is closed, and stays closed: iOS starts it in the background to send what you wrote on the notification.
  func test4ReplyFromAPush() async throws {
    try begin()
    let box = try environment("HARMONIA_PUSHBOX")
    app.terminate()
    XCUIDevice.shared.press(.home)
    pause(2)
    let target = try await channel("morning-brief")
    try push("👩🏻‍💼 Emily · #morning-brief", "Shall I move the 10:30?", channel: target, to: box)
    let banner = try notification("Shall I move", within: 40)
    banner.press(forDuration: 1.5)
    // Reply is the only button a message has, so iOS opens its text field right away.
    let send = springboard.buttons["Send"].firstMatch
    try require(send.waitForExistence(timeout: 10), "The notification has no reply field")
    springboard.typeText("Yes, to 11:00")
    photograph("15 reply")
    send.tap()

    var arrived = false
    for _ in 0..<20 {
      let messages = try await get("/api/channels/\(target)/messages") as? [[String: Any]] ?? []
      arrived = messages.contains { $0["author"] as? String == "user" && $0["text"] as? String == "Yes, to 11:00" }
      if arrived { break }
      pause(1)
    }
    XCTAssertTrue(arrived, "The Mac didn't get the reply")
  }

  func test5DarkMode() async throws {
    try begin()
    let box = try environment("HARMONIA_PUSHBOX")
    try "dark".write(toFile: box, atomically: true, encoding: .utf8)
    pause(4)
    app.launch()
    try require(onPage("csv-export").waitForExistence(timeout: 60), "The page didn't come up")
    pause(4)
    photograph("16 dark list")
    let target = try await channel("csv-export")
    app.open(try link("channel/\(target)"))
    pause(4)
    photograph("17 dark conversation")
  }

  // MARK: Helpers

  /// What the Mac would have Apple deliver (phone-api.ts), handed to Tests/courier.sh.
  private func push(_ title: String, _ body: String, channel: String, to box: String) throws {
    let payload: [String: Any] = [
      "aps": [
        "alert": ["title": title, "body": body], "sound": "default", "badge": 3, "thread-id": channel, "category": "MESSAGE",
        "content-available": 1,
      ] as [String: Any],
      "channel": channel, "message": UUID().uuidString, "kind": "text",
    ]
    try JSONSerialization.data(withJSONObject: payload).write(to: URL(fileURLWithPath: box), options: .atomic)
  }

  private func onPage(_ text: String) -> XCUIElement {
    app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  /// Waits for a notification's banner, found by what it says: what kind of element a banner is changes between iOS
  /// versions. Without one, the pictures taken meanwhile show what there was instead.
  private func notification(_ text: String, within seconds: Int) throws -> XCUIElement {
    let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    var meanwhile: [XCTAttachment] = []
    for second in 0..<seconds {
      if banner.waitForExistence(timeout: 1) { return banner }
      if second % 3 == 0 { meanwhile.append(XCTAttachment(screenshot: XCUIScreen.main.screenshot())) }
    }
    for (n, picture) in meanwhile.enumerated() {
      picture.name = "9\(n / 10) waiting for a notification \(n)"
      picture.lifetime = .keepAlways
      add(picture)
    }
    throw Stopped(why: "No notification that says “\(text)”")
  }

  /// Ends the test here: an async test goes on after a failed assertion, whatever continueAfterFailure says.
  private func require(_ holds: Bool, _ why: String) throws {
    if !holds { throw Stopped(why: why) }
  }

  private struct Stopped: LocalizedError {
    let why: String
    var errorDescription: String? { why }
  }

  private func link(_ path: String) throws -> URL { try XCTUnwrap(URL(string: "harmonia://\(path)")) }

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

  /// The id of one of the demo data's channels.
  private func channel(_ name: String) async throws -> String {
    let state = try await get("/api/state") as? [String: Any]
    let found = (state?["channels"] as? [[String: Any]])?.first { $0["name"] as? String == name }
    return try XCTUnwrap(found?["id"] as? String, "No #\(name) in the demo data")
  }

  /// How the channel's last permission request stands: pending, once, always, denied.
  private func permission(in channel: String) async throws -> String? {
    let messages = try await get("/api/channels/\(channel)/messages") as? [[String: Any]]
    let asked = messages?.last { $0["kind"] as? String == "permission" }
    return ((asked?["meta"] as? [String: Any])?["permission"] as? [String: Any])?["status"] as? String
  }

  private func get(_ path: String) async throws -> Any {
    let url = try XCTUnwrap(URL(string: mac + path))
    let (data, _) = try await URLSession.shared.data(from: url)
    return try JSONSerialization.jsonObject(with: data)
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
