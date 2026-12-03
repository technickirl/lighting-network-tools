// Makes the two app icons from luminex-commission-go/icon/artwork.jpg, so no image
// is kept in git twice. Run by build.sh:
//   swift icons.swift <artwork.jpg> <Commission.png> <CommissionLive.png>
// Both are 1024 x 1024 PNG with no alpha, as the App Store wants. The LIVE one has
// a red band reading LIVE across the bottom, so the two apps differ at a glance.
// CoreGraphics only: AppKit drawing does not work reliably outside an app.

import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
func fail(_ why: String) -> Never {
    FileHandle.standardError.write("icons.swift: \(why)\n".data(using: .utf8)!)
    exit(1)
}
guard args.count == 4 else { fail("usage: swift icons.swift <artwork.jpg> <out.png> <out-live.png>") }
guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil),
      let art = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("cannot read \(args[1])") }
let size = 1024

func render(live: Bool, to path: String) {
    guard let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpace(name: CGColorSpace.sRGB)!,
                              bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { fail("no context") }
    ctx.interpolationQuality = .high
    ctx.draw(art, in: CGRect(x: 0, y: 0, width: size, height: size))
    if live {
        let band = CGRect(x: 0, y: 0, width: size, height: 230)
        ctx.setFillColor(CGColor(srgbRed: 0.85, green: 0.1, blue: 0.1, alpha: 1))
        ctx.fill(band)
        let font = CTFontCreateWithName("Helvetica-Bold" as CFString, 170, nil)
        let text = NSAttributedString(string: "LIVE", attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1),
        ])
        let line = CTLineCreateWithAttributedString(text)
        let bounds = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
        ctx.textPosition = CGPoint(x: (CGFloat(size) - bounds.width) / 2 - bounds.minX,
                                   y: (band.height - bounds.height) / 2 - bounds.minY)
        CTLineDraw(line, ctx)
    }
    guard let image = ctx.makeImage(),
          let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { fail("cannot write \(path)") }
    CGImageDestinationAddImage(dest, image, nil)
    guard CGImageDestinationFinalize(dest) else { fail("cannot write \(path)") }
}

render(live: false, to: args[2])
render(live: true, to: args[3])
