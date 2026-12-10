// Renders «Обідок» pictures from the same Swift renderer the launcher ships
// (packaging/MenuBar/ObidokIcon.swift). Built and run by scripts/render-obidok-icons.sh.
//
//   finder <dir>  the Finder extension's root-item template (16 pt: 16 px bitmap + 32 px vector)
//   shots  <dir>  every state, light and dark, for comparing with the approved sheet
import AppKit
import CoreGraphics
import Foundation

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}

func writePNG(_ image: CGImage, _ path: String) {
  let rep = NSBitmapImageRep(cgImage: image)
  guard let data = rep.representation(using: .png, properties: [:]) else { fail("PNG_ENCODE_FAILED \(path)") }
  do { try data.write(to: URL(fileURLWithPath: path)) } catch { fail("WRITE_FAILED \(path)") }
}

/// A plain RGBA canvas in pixel units, origin top-left.
final class Sheet {
  let width: Int
  let height: Int
  let context: CGContext

  init(width: Int, height: Int, background: CGColor) {
    self.width = width
    self.height = height
    context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.setFillColor(background)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  }

  func fill(_ x: Int, _ y: Int, _ w: Int, _ h: Int, _ colour: CGColor) {
    context.setFillColor(colour)
    context.fill(CGRect(x: x, y: height - y - h, width: w, height: h))
  }

  /// Draws `image` at (x, y) from the top-left, scaled `factor` times with nearest pixels.
  func place(_ image: CGImage, _ x: Int, _ y: Int, factor: Int = 1) {
    context.interpolationQuality = .none
    let w = image.width * factor
    let h = image.height * factor
    context.draw(image, in: CGRect(x: x, y: height - y - h, width: w, height: h))
  }

  func image() -> CGImage { context.makeImage()! }
}

/// The picture as the menu bar would show it: the template tinted with the bar's ink,
/// the colour layer over it.
func composite(_ layers: ObidokLayers, dark: Bool) -> CGImage {
  let size = layers.template.width
  let palette = ObidokPalette.forAppearance(dark: dark)
  let out = ObidokCanvas(size: size)
  let c = out.context
  // ObidokCanvas draws y-down; CGImage drawing wants the plain CTM.
  c.saveGState()
  c.concatenate(c.ctm.inverted())
  let rect = CGRect(x: 0, y: 0, width: size, height: size)
  c.saveGState()
  c.clip(to: rect, mask: alphaMask(layers.template))
  c.setFillColor(palette.ink)
  c.fill(rect)
  c.restoreGState()
  if let colour = layers.colour { c.draw(colour, in: rect) }
  c.restoreGState()
  return out.image()
}

/// CGContext.clip(to:mask:) reads a grayscale image as coverage; make one from alpha.
func alphaMask(_ image: CGImage) -> CGImage {
  let size = image.width
  let source = ObidokCanvas(size: size)
  source.context.saveGState()
  source.context.concatenate(source.context.ctm.inverted())
  source.context.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
  source.context.restoreGState()
  var gray = [UInt8](repeating: 0, count: size * size)
  for i in 0..<(size * size) { gray[i] = source.alpha(at: i) }
  let provider = CGDataProvider(data: Data(gray) as CFData)!
  return CGImage(
    width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: size,
    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(rawValue: 0),
    provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
}

func gray(_ hex: Int, _ alpha: CGFloat = 1) -> CGColor {
  CGColor(
    srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
    blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
}

let states: [(slug: String, state: ObidokState)] = [
  ("idle", ObidokState()),
  ("load-light", ObidokState(kind: .load(1))),
  ("load-medium", ObidokState(kind: .load(2))),
  ("load-heavy", ObidokState(kind: .load(3))),
  ("transcription-40", ObidokState(kind: .task(.transcription), progress: 40)),
  ("compression-55", ObidokState(kind: .task(.compression), progress: 55)),
  ("conversion-70", ObidokState(kind: .task(.conversion), progress: 70)),
  ("catalog-30", ObidokState(kind: .task(.catalog), progress: 30)),
  ("error", ObidokState(error: true)),
  ("offline", ObidokState(offline: true)),
  ("transcription-60-error", ObidokState(kind: .task(.transcription), progress: 60, error: true)),
].map { ($0.0, $0.1.sheetFrame) }

let arguments = CommandLine.arguments
guard arguments.count == 3 else { fail("usage: obidok (finder|shots) <dir>") }
let directory = arguments[2]
try? FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)

switch arguments[1] {
case "finder":
  let idle = ObidokState()
  writePNG(
    ObidokRenderer.bitmap(idle, box: .menuItem, dark: false).template,
    "\(directory)/SotyMenuTemplate.png")
  writePNG(
    ObidokRenderer.vector(idle, pixels: 32, dark: false).template,
    "\(directory)/SotyMenuTemplate@2x.png")
case "shots":
  // Per state: the vector ×4 tiles exactly as the approved sheet draws them (144 px on
  // white / #1f1e22, 4 px padding), the real @2x and @1x sizes on a bar, and @1x ×8.
  let light = gray(0xffffff)
  let darkTile = gray(0x1f1e22)
  let barLight = gray(0xeceaee)
  let barDark = gray(0x232127)
  var rows: [CGImage] = []
  for (slug, state) in states {
    let row = Sheet(width: 152 * 2 + 152 * 2 + 92 * 2 + 16 * 6, height: 152, background: gray(0xf6f5f2))
    var x = 0
    for dark in [false, true] {
      row.fill(x, 0, 152, 152, dark ? darkTile : light)
      row.place(composite(ObidokRenderer.vector(state, pixels: 144, dark: dark), dark: dark), x + 4, 4)
      writePNG(
        composite(ObidokRenderer.vector(state, pixels: 144, dark: dark), dark: dark),
        "\(directory)/icon-\(slug)-\(dark ? "dark" : "light")-x4.png")
      x += 152 + 16
    }
    for dark in [false, true] {
      // @1x pixel bitmap ×8.
      row.fill(x, 0, 152, 152, dark ? darkTile : light)
      row.place(composite(ObidokRenderer.bitmap(state, box: .menuBar, dark: dark), dark: dark), x + 4, 4, factor: 8)
      x += 152 + 16
    }
    for dark in [false, true] {
      // Real size: @2x (36 px) above @1x (18 px), on a menu-bar coloured strip.
      row.fill(x, 0, 92, 152, dark ? barDark : barLight)
      row.place(composite(ObidokRenderer.vector(state, pixels: 36, dark: dark), dark: dark), x + 28, 30)
      row.place(composite(ObidokRenderer.bitmap(state, box: .menuBar, dark: dark), dark: dark), x + 37, 100)
      x += 92 + 16
    }
    let picture = row.image()
    writePNG(picture, "\(directory)/icon-\(slug).png")
    rows.append(picture)
  }
  let sheet = Sheet(width: rows[0].width + 32, height: rows.count * 168 + 16, background: gray(0xf6f5f2))
  for (index, row) in rows.enumerated() { sheet.place(row, 16, 16 + index * 168) }
  writePNG(sheet.image(), "\(directory)/icon-sheet.png")
  // The pixel bitmaps as text, to compare cell by cell with the sheet's 16 px column:
  // '#' ink, '+' faded track, 'h' honey, 'e' red, '.' nothing.
  var text = ""
  for (slug, state) in states {
    for (name, box) in [("16", ObidokRenderer.PixelBox.menuItem), ("18", .menuBar)] {
      let layers = ObidokRenderer.bitmap(state, box: box, dark: false)
      let template = ObidokCanvas(size: box.size)
      let colour = ObidokCanvas(size: box.size)
      for (canvas, image) in [(template, layers.template), (colour, layers.colour)] {
        guard let image else { continue }
        canvas.context.saveGState()
        canvas.context.concatenate(canvas.context.ctm.inverted())
        canvas.context.draw(image, in: CGRect(x: 0, y: 0, width: box.size, height: box.size))
        canvas.context.restoreGState()
      }
      text += "\(slug) \(name)\n"
      for y in 0..<box.size {
        for x in 0..<box.size {
          let i = y * box.size + x
          let c = colour.bytes
          if c[i * 4 + 3] > 0 {
            text += c[i * 4] > 200 && c[i * 4 + 1] > 100 ? "h" : "e"
          } else {
            let a = template.alpha(at: i)
            text += a == 255 ? "#" : a > 0 ? "+" : "."
          }
        }
        text += "\n"
      }
    }
  }
  try? text.write(toFile: "\(directory)/bitmaps.txt", atomically: true, encoding: .utf8)
default:
  fail("usage: obidok (finder|shots) <dir>")
}
