// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Flyover",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .library(
            name: "FlyoverCore",
            targets: ["FlyoverCore"]
        ),
        .executable(
            name: "FlyoverApp",
            targets: ["FlyoverApp"]
        )
    ],
    targets: [
        .target(
            name: "FlyoverCore",
            resources: [
                .process("Resources")
            ]
        ),
        .executableTarget(
            name: "FlyoverApp",
            dependencies: ["FlyoverCore"]
        ),
        .executableTarget(
            name: "FlyoverSelfTest",
            dependencies: ["FlyoverCore"]
        )
    ]
)
