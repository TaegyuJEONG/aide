// swift-tools-version:5.9
import PackageDescription

// Info.plist must be embedded in the executable so that macOS can read the microphone/speech recognition permission text.
let package = Package(
    name: "fnhelper",
    platforms: [.macOS(.v14)],
    targets: [.executableTarget(
        name: "fnhelper", path: "Sources/fnhelper", exclude: ["Info.plist"],
        linkerSettings: [.unsafeFlags(["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist",
                                       "-Xlinker", "Sources/fnhelper/Info.plist"])])]
)
