import XCTest

final class SampleTests: XCTestCase {
  func testItOpens() {
    let app = XCUIApplication()
    app.launch()
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
  }
}
