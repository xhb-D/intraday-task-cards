// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "MacOSChimePOC", platforms: [.macOS(.v13)], products: [.executable(name: "chime-helper", targets: ["ChimeHelper"]), .executable(name: "ChimeHelperHost", targets: ["ChimeReleaseHost"])], targets: [.target(name: "ChimeCore"), .executableTarget(name: "ChimeHelper", dependencies: ["ChimeCore"]), .executableTarget(name: "ChimeReleaseHost", dependencies: ["ChimeCore"]), .testTarget(name: "ChimeCoreTests", dependencies: ["ChimeCore"], resources: [.copy("Fixtures")])])
