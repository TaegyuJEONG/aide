// swift-tools-version:5.9
import PackageDescription

// Info.plist를 실행 파일에 넣어야 마이크/음성 인식 권한 문구를 macOS가 읽을 수 있다.
let package = Package(
    name: "fnhelper",
    platforms: [.macOS(.v14)],
    targets: [.executableTarget(
        name: "fnhelper", path: "Sources/fnhelper", exclude: ["Info.plist"],
        linkerSettings: [.unsafeFlags(["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist",
                                       "-Xlinker", "Sources/fnhelper/Info.plist"])])]
)
