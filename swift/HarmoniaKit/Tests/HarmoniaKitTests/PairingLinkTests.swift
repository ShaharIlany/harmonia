import XCTest
@testable import HarmoniaKit

final class PairingLinkTests: XCTestCase {
    private func link(_ text: String) -> PairingLink? {
        URL(string: text).flatMap(PairingLink.init(url:))
    }

    func testReadsCodeNameAndAddressesInOrder() throws {
        let link = try XCTUnwrap(link("harmonia://pair?c=ABCD2345&n=Alex%E2%80%99s%20MacBook&u=http%3A%2F%2F192.168.1.20%3A4750&u=http%3A%2F%2F100.64.0.7%3A4750"))
        XCTAssertEqual(link.code, "ABCD2345")
        XCTAssertEqual(link.name, "Alex’s MacBook")
        XCTAssertEqual(link.urls.map(\.absoluteString), ["http://192.168.1.20:4750", "http://100.64.0.7:4750"])
    }

    func testReadsUnescapedAddresses() {
        XCTAssertEqual(link("harmonia://pair?c=ABCD2345&n=Mac&u=http://192.168.1.20:4750")?.urls.map(\.absoluteString), ["http://192.168.1.20:4750"])
    }

    func testReadsSpacesWrittenAsPlus() {
        XCTAssertEqual(link("harmonia://pair?c=ABCD2345&n=Alex%27s+Mac%2B&u=http%3A%2F%2Fmac.local%3A4750")?.name, "Alex's Mac+")
    }

    func testCodeIgnoresCaseDashesAndSpaces() {
        XCTAssertEqual(link("harmonia://pair?c=abcd-2345&u=http://a.local")?.code, "ABCD2345")
        XCTAssertEqual(PairingLink.code(" abcd 2345 "), "ABCD2345")
    }

    func testANameIsOptional() {
        XCTAssertEqual(link("harmonia://pair?c=ABCD2345&u=http://a.local")?.name, "Mac")
    }

    func testRefusesWhatIsNoPairingLink() {
        for bad in [
            "https://pair?c=ABCD2345&u=http://a.local", // another scheme
            "harmonia://channel/abc", // another kind of link
            "harmonia://pair", // nothing in it
            "harmonia://pair?u=http://a.local", // no code
            "harmonia://pair?c=ABC&u=http://a.local", // a short code
            "harmonia://pair?c=ABCD2340&u=http://a.local", // a zero is never in a code
            "harmonia://pair?c=ABCD2345", // no address
            "harmonia://pair?c=ABCD2345&u=javascript:alert(1)", // not a web address
            "harmonia://pair?c=ABCD2345&u=file:///etc/passwd",
            "harmonia://pair?c=ABCD2345&u=http://user:secret@a.local",
        ] {
            XCTAssertNil(link(bad), bad)
        }
    }

    func testKeepsTheGoodAddressesOfAMixedLink() {
        XCTAssertEqual(link("harmonia://pair?c=ABCD2345&u=ftp://a.local&u=https://b.example&u=https://b.example")?.urls.map(\.absoluteString), ["https://b.example"])
    }
}
