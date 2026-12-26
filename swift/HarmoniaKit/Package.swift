// swift-tools-version: 5.9
import PackageDescription

// Everything Swift that more than one of Harmonia's Apple targets needs: the iOS app, its widgets, and the Mac app.
// The Mac app doesn't use this file: macapp/build.sh hands the sources straight to swiftc as part of its own module.
// So: no dependencies, no resources (there is no Bundle.module there), and no top-level code.
let package = Package(
    name: "HarmoniaKit",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [.library(name: "HarmoniaKit", targets: ["HarmoniaKit"])],
    targets: [
        .target(name: "HarmoniaKit"),
        .testTarget(name: "HarmoniaKitTests", dependencies: ["HarmoniaKit"]),
    ]
)
