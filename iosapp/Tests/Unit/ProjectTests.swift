import HarmoniaKit
import XCTest

/// What the project has to get right for the app, its widgets and iOS to find each other. These are settings, not code,
/// so nothing but a run shows that one is missing.
final class ProjectTests: XCTestCase {
  private var info: [String: Any] { Bundle.main.infoDictionary ?? [:] }

  func testTheAppAndItsWidgetsShareAnAppGroup() {
    XCTAssertEqual(info["HarmoniaAppGroup"] as? String, "group.\(Bundle.main.bundleIdentifier ?? "")")
    XCTAssertEqual(LinkStore.appGroup, info["HarmoniaAppGroup"] as? String)
    XCTAssertNotNil(
      FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: LinkStore.appGroup),
      "The build has no app group entitlement, so the widgets can't see the app's pairing.")
  }

  func testTheWidgetsAreInTheApp() throws {
    let plugins = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
    let names = try FileManager.default.contentsOfDirectory(atPath: plugins.path)
    XCTAssertTrue(names.contains("HarmoniaWidgets.appex"), "\(names)")
    // Apple asks for a privacy manifest in both.
    XCTAssertNotNil(Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
    let widgets = Bundle(url: plugins.appendingPathComponent("HarmoniaWidgets.appex"))
    XCTAssertNotNil(widgets?.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
  }

  func testIOSIsToldWhatTheAppNeeds() {
    XCTAssertEqual(info["NSBonjourServices"] as? [String], ["_harmonia._tcp"])
    XCTAssertNotNil(info["NSLocalNetworkUsageDescription"])
    XCTAssertNotNil(info["NSCameraUsageDescription"])
    let ats = info["NSAppTransportSecurity"] as? [String: Any]
    XCTAssertEqual(ats?["NSAllowsArbitraryLoads"] as? Bool, true)
    XCTAssertEqual(info["BGTaskSchedulerPermittedIdentifiers"] as? [String], ["\(Bundle.main.bundleIdentifier ?? "").refresh"])
  }
}
