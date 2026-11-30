import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// Offline deterministic App Icon derivation from the finalized master PNG.
// Derives macOS .iconset PNGs (16px..1024px), macOS .icns container, and mobile PWA PNGs
// (icon-192.png, icon-512.png, apple-touch-icon.png) without procedural vector drawing.
//
// Usage:
//   swift build-icon.swift <output-iconset-dir> [<master-png>]
//   swift build-icon.swift [--master <path>] [--iconset-dir <dir>] [--icns-out <path>] [--pwa-dir <dir>]

enum IconError: Error, CustomStringConvertible {
    case usage(String)
    case missingMaster(String)
    case invalidMaster(String)
    case renderFailed(String)

    var description: String {
        switch self {
        case .usage(let msg): return msg
        case .missingMaster(let msg): return msg
        case .invalidMaster(let msg): return msg
        case .renderFailed(let msg): return msg
        }
    }
}

struct Options {
    var masterPath: String?
    var iconsetDir: String?
    var icnsOut: String?
    var pwaDir: String?
}

struct MacIconSpec {
    let filename: String
    let fourCC: String
    let pixels: Int
    let dpi: Double
}

let macIconSpecs: [MacIconSpec] = [
    MacIconSpec(filename: "icon_16x16.png", fourCC: "icp4", pixels: 16, dpi: 72.0),
    MacIconSpec(filename: "icon_16x16@2x.png", fourCC: "ic11", pixels: 32, dpi: 144.0),
    MacIconSpec(filename: "icon_32x32.png", fourCC: "icp5", pixels: 32, dpi: 72.0),
    MacIconSpec(filename: "icon_32x32@2x.png", fourCC: "ic12", pixels: 64, dpi: 144.0),
    MacIconSpec(filename: "icon_128x128.png", fourCC: "ic07", pixels: 128, dpi: 72.0),
    MacIconSpec(filename: "icon_128x128@2x.png", fourCC: "ic13", pixels: 256, dpi: 144.0),
    MacIconSpec(filename: "icon_256x256.png", fourCC: "ic08", pixels: 256, dpi: 72.0),
    MacIconSpec(filename: "icon_256x256@2x.png", fourCC: "ic14", pixels: 512, dpi: 144.0),
    MacIconSpec(filename: "icon_512x512.png", fourCC: "ic09", pixels: 512, dpi: 72.0),
    MacIconSpec(filename: "icon_512x512@2x.png", fourCC: "ic10", pixels: 1024, dpi: 144.0),
]

func defaultMasterPath() -> String {
    let scriptURL = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
    let repoRoot = scriptURL.deletingLastPathComponent().deletingLastPathComponent()
    return repoRoot
        .appendingPathComponent("web/assets-src/app-icon/app-icon-master.png")
        .path
}

func parseArgs(_ args: [String]) throws -> Options {
    var opts = Options()
    var positional: [String] = []
    var idx = 1
    while idx < args.count {
        let arg = args[idx]
        switch arg {
        case "--master":
            idx += 1
            guard idx < args.count else {
                throw IconError.usage("Missing value for --master")
            }
            opts.masterPath = args[idx]
        case "--iconset-dir":
            idx += 1
            guard idx < args.count else {
                throw IconError.usage("Missing value for --iconset-dir")
            }
            opts.iconsetDir = args[idx]
        case "--icns-out":
            idx += 1
            guard idx < args.count else {
                throw IconError.usage("Missing value for --icns-out")
            }
            opts.icnsOut = args[idx]
        case "--pwa-dir":
            idx += 1
            guard idx < args.count else {
                throw IconError.usage("Missing value for --pwa-dir")
            }
            opts.pwaDir = args[idx]
        case "-h", "--help":
            throw IconError.usage(
                "Usage: swift build-icon.swift <output-iconset-dir> [<master-png>]\n" +
                "   or: swift build-icon.swift [--master <path>] [--iconset-dir <dir>] [--icns-out <path>] [--pwa-dir <dir>]"
            )
        default:
            if arg.hasPrefix("-") {
                throw IconError.usage("Unknown option: \(arg)")
            }
            positional.append(arg)
        }
        idx += 1
    }

    if positional.count > 2 {
        throw IconError.usage("Too many positional arguments")
    }
    if positional.count >= 1 {
        guard opts.iconsetDir == nil else {
            throw IconError.usage("Specify output iconset dir either positionally or via --iconset-dir")
        }
        opts.iconsetDir = positional[0]
    }
    if positional.count == 2 {
        guard opts.masterPath == nil else {
            throw IconError.usage("Specify master PNG either positionally or via --master")
        }
        opts.masterPath = positional[1]
    }

    if opts.iconsetDir == nil && opts.icnsOut == nil && opts.pwaDir == nil {
        throw IconError.usage("At least one of <output-iconset-dir>, --iconset-dir, --icns-out, or --pwa-dir is required")
    }
    if opts.masterPath == nil {
        opts.masterPath = defaultMasterPath()
    }
    return opts
}

func loadMasterImage(at path: String) throws -> CGImage {
    guard FileManager.default.fileExists(atPath: path) else {
        throw IconError.missingMaster("Master PNG not found: \(path)")
    }
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        throw IconError.invalidMaster("Failed to decode master PNG: \(path)")
    }
    guard img.width >= 1024 && img.height >= 1024 else {
        throw IconError.invalidMaster(
            "Master PNG must be at least 1024x1024, got \(img.width)x\(img.height)"
        )
    }
    guard img.width == img.height else {
        throw IconError.invalidMaster(
            "Master PNG must be square, got \(img.width)x\(img.height)"
        )
    }
    return img
}

func cropNormalizedSquare(_ image: CGImage, centerX: CGFloat, centerY: CGFloat, spanRatio: CGFloat) throws -> CGImage {
    let w = CGFloat(image.width)
    let h = CGFloat(image.height)
    let span = round(min(w, h) * spanRatio)
    let originX = max(0, min(w - span, round(w * centerX - span / 2.0)))
    let originY = max(0, min(h - span, round(h * centerY - span / 2.0)))
    let cropRect = CGRect(x: originX, y: originY, width: span, height: span)
    guard let cropped = image.cropping(to: cropRect) else {
        throw IconError.renderFailed("Failed to crop master PNG to \(cropRect)")
    }
    return cropped
}

func encodePngData(_ image: CGImage, dpi: Double = 72.0) throws -> Data {
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data as CFMutableData, UTType.png.identifier as CFString, 1, nil) else {
        throw IconError.renderFailed("Failed to create in-memory PNG destination")
    }
    let props: [CFString: Any] = [
        kCGImagePropertyDPIWidth: dpi,
        kCGImagePropertyDPIHeight: dpi,
    ]
    CGImageDestinationAddImage(dest, image, props as CFDictionary)
    guard CGImageDestinationFinalize(dest) else {
        throw IconError.renderFailed("Failed to finalize PNG data")
    }
    return data as Data
}

func renderMacIcon(badge: CGImage, size: Int) throws -> CGImage {
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    guard let ctx = CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: size * 4,
        space: cs,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
        throw IconError.renderFailed("Failed to create macOS CGContext for size \(size)")
    }

    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)
    ctx.interpolationQuality = .high

    let scale = CGFloat(size) / 1024.0
    // Apple macOS HIG proportions on 1024x1024 canvas: 824x824 badge with 100px transparent margin
    let badgeRect = CGRect(x: 100.0 * scale, y: 100.0 * scale, width: 824.0 * scale, height: 824.0 * scale)
    let cornerRadius = 185.0 * scale
    let badgePath = CGPath(roundedRect: badgeRect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

    // Subtle macOS Dock drop shadow beneath the clipped badge (CoreGraphics y points up)
    ctx.saveGState()
    ctx.setShadow(
        offset: CGSize(width: 0, height: -10.0 * scale),
        blur: 18.0 * scale,
        color: CGColor(srgbRed: 0.0, green: 0.0, blue: 0.0, alpha: 0.34)
    )
    ctx.setFillColor(CGColor(srgbRed: 0.08, green: 0.09, blue: 0.09, alpha: 1.0))
    ctx.addPath(badgePath)
    ctx.fillPath()
    ctx.restoreGState()

    // Draw the finalized golden badge clipped cleanly to the Apple HIG rounded rect
    ctx.saveGState()
    ctx.addPath(badgePath)
    ctx.clip()
    ctx.draw(badge, in: badgeRect)
    ctx.restoreGState()

    guard let out = ctx.makeImage() else {
        throw IconError.renderFailed("Failed to snapshot macOS CGImage for size \(size)")
    }
    return out
}

func renderPwaIcon(source: CGImage, size: Int) throws -> CGImage {
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    // Opaque RGBA (noneSkipLast) ensures zero alpha artifacts on iOS Home Screen & Android maskable launchers
    guard let ctx = CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: size * 4,
        space: cs,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else {
        throw IconError.renderFailed("Failed to create PWA CGContext for size \(size)")
    }

    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)
    ctx.interpolationQuality = .high
    ctx.draw(source, in: CGRect(x: 0, y: 0, width: size, height: size))

    guard let out = ctx.makeImage() else {
        throw IconError.renderFailed("Failed to snapshot PWA CGImage for size \(size)")
    }
    return out
}

func appendUInt32BE(_ value: UInt32, to data: inout Data) {
    var be = value.bigEndian
    withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
}

func assembleIcns(chunks: [(fourCC: String, png: Data)]) throws -> Data {
    var body = Data()
    for chunk in chunks {
        let tag = Data(chunk.fourCC.utf8)
        guard tag.count == 4 else {
            throw IconError.renderFailed("Invalid ICNS FourCC: \(chunk.fourCC)")
        }
        body.append(tag)
        appendUInt32BE(UInt32(8 + chunk.png.count), to: &body)
        body.append(chunk.png)
    }

    var icns = Data()
    icns.append(Data("icns".utf8))
    appendUInt32BE(UInt32(8 + body.count), to: &icns)
    icns.append(body)
    return icns
}

do {
    let opts = try parseArgs(CommandLine.arguments)
    let master = try loadMasterImage(at: opts.masterPath!)

    // Badge center & crop ratios measured on finalized 2048x2048 app-icon-master.png:
    // - Badge bbox: left=272, right=1776, top=270, bottom=1771 (center=(0.500, 0.4985), size=1504x1502).
    // - macOS .icns clips tightly inside the golden rim (1500/2048 = 0.732421875) onto transparent HIG margin.
    // - Mobile PWA keeps a clean ~5.2% dark obsidian bleed (1680/2048 = 0.8203125) for iOS squircle & Android maskable safety.
    let badgeCenterX: CGFloat = 0.500
    let badgeCenterY: CGFloat = 0.4985

    if opts.iconsetDir != nil || opts.icnsOut != nil {
        let macBadge = try cropNormalizedSquare(master, centerX: badgeCenterX, centerY: badgeCenterY, spanRatio: 1500.0 / 2048.0)

        var iconsetURL: URL?
        if let dir = opts.iconsetDir {
            let url = URL(fileURLWithPath: dir, isDirectory: true)
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            iconsetURL = url
        }

        var icnsChunks: [(fourCC: String, png: Data)] = []
        for spec in macIconSpecs {
            let rendered = try renderMacIcon(badge: macBadge, size: spec.pixels)
            let png = try encodePngData(rendered, dpi: spec.dpi)
            if let dirURL = iconsetURL {
                try png.write(to: dirURL.appendingPathComponent(spec.filename), options: .atomic)
            }
            if opts.icnsOut != nil {
                icnsChunks.append((fourCC: spec.fourCC, png: png))
            }
        }

        if let icnsPath = opts.icnsOut {
            let icnsURL = URL(fileURLWithPath: icnsPath)
            try FileManager.default.createDirectory(at: icnsURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let icnsData = try assembleIcns(chunks: icnsChunks)
            try icnsData.write(to: icnsURL, options: .atomic)
        }
    }

    if let pwaDir = opts.pwaDir {
        let pwaCrop = try cropNormalizedSquare(master, centerX: badgeCenterX, centerY: badgeCenterY, spanRatio: 1680.0 / 2048.0)
        let pwaURL = URL(fileURLWithPath: pwaDir, isDirectory: true)
        try FileManager.default.createDirectory(at: pwaURL, withIntermediateDirectories: true)

        let pwaSpecs: [(String, Int)] = [
            ("icon-192.png", 192),
            ("icon-512.png", 512),
            ("apple-touch-icon.png", 180),
        ]
        for (filename, px) in pwaSpecs {
            let rendered = try renderPwaIcon(source: pwaCrop, size: px)
            let png = try encodePngData(rendered, dpi: 72.0)
            try png.write(to: pwaURL.appendingPathComponent(filename), options: .atomic)
        }
    }
} catch {
    fputs("ERROR: \(error)\n", stderr)
    exit(1)
}
