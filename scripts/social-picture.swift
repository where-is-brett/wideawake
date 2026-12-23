// Makes docs/guide/images/social.png, the picture for shared links, from social.svg beside it.
// macOS only: it draws with the system's own renderer, through the Swift in Apple's command line tools.
// Run it with: swift scripts/social-picture.swift
// That renderer reads only part of SVG's styling: it skips the `font:` shorthand, bold and a <tspan>'s
// colour, lets a style rule for `text` win over a class, and takes only the first name of a font list. So
// set family, size and colour as attributes, as social.svg does, and look at the PNG after a change.
import AppKit

func stop(_ message: String, _ code: Int32) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(code)
}

if CommandLine.arguments.count > 1 { stop("usage: swift scripts/social-picture.swift", 2) }

let width = 1280
let height = 640
let images = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
  .appendingPathComponent("docs/guide/images")
let source = images.appendingPathComponent("social.svg")
let output = images.appendingPathComponent("social.png")

guard let svg = NSImage(contentsOf: source) else { stop("cannot read \(source.path) as an SVG", 1) }
if svg.size != NSSize(width: width, height: height) {
  stop("social.svg must be \(width) by \(height), and is \(Int(svg.size.width)) by \(Int(svg.size.height))", 1)
}

guard let canvas = CGContext(
  data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
  space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
else { stop("cannot make a canvas", 1) }
NSGraphicsContext.current = NSGraphicsContext(cgContext: canvas, flipped: false)
svg.draw(in: NSRect(x: 0, y: 0, width: width, height: height))
guard let drawn = canvas.makeImage(),
  let png = NSBitmapImageRep(cgImage: drawn).representation(using: .png, properties: [:])
else { stop("cannot make the PNG", 1) }

// macOS adds an EXIF chunk. Only the chunks that hold the picture itself are kept.
let bytes = [UInt8](png)
var kept = Array(bytes[0..<8])
var at = 8
while at + 12 <= bytes.count {
  let size = bytes[at..<at + 4].reduce(0) { $0 << 8 | Int($1) }
  let name = String(decoding: bytes[at + 4..<at + 8], as: UTF8.self)
  if ["IHDR", "sRGB", "PLTE", "IDAT", "IEND"].contains(name) { kept += bytes[at..<at + 12 + size] }
  at += 12 + size
}

do { try Data(kept).write(to: output) } catch { stop("cannot write \(output.path): \(error.localizedDescription)", 1) }
print("docs/guide/images/social.png: \(width) by \(height), \(kept.count) bytes")
