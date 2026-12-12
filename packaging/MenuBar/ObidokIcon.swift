import AppKit
import CoreGraphics

// «Обідок» — the Soty menu-bar mark: a hexagon rim that doubles as the progress ring,
// with the S at rest or the current task's sign inside.
//
// A line-for-line port of the approved drawing source
// (fleur/finder-transcribe/icons/src/v2p.js + icons.js helpers):
//  - @2x and every enlarged view: the smooth vector, authored in an 18 pt box;
//  - @1x (18 px menu bar, 16 px Finder menu): the pixel-hinted bitmap, because a
//    vector hexagon at one pixel per point turns into grey antialiasing mush.
// Keep the numbers here equal to that source: the approved sheet was drawn from it.
//
// Every picture comes out as two layers. The template layer (ink and the faded track)
// lets AppKit pick the foreground for the menu bar it sits on; the colour layer (honey
// arc, red dot) is drawn untinted on top, so it needs the bar's appearance.

enum ObidokTask: Hashable {
  case transcription
  case compression
  case conversion
  case catalog
}

struct ObidokState: Hashable {
  enum Kind: Hashable {
    case idle
    /// 1 light, 2 medium, 3 heavy: a comet runs round the rim.
    case load(Int)
    /// The rim fills with honey as the task progresses.
    case task(ObidokTask)
  }

  var kind: Kind = .idle
  /// 0…100, whole percent: finer steps would not move a pixel and would only grow the cache.
  var progress = 0
  var error = false
  var offline = false
  /// Animation frame; only `load` and `catalog` move.
  var frame = 0

  static let loadFPS = [4, 6, 8]
  /// Frames after which a comet is back where it started (n · speed / fps is whole).
  static let loadPeriod = [80, 12, 32]

  var level: Int {
    if case .load(let level) = kind { return min(max(level, 1), 3) }
    return 0
  }

  /// 0 for everything that does not move: then nothing is scheduled at all.
  var framesPerSecond: Int {
    if offline { return 0 }
    switch kind {
    case .load: return ObidokState.loadFPS[level - 1]
    case .task(.catalog): return 4
    default: return 0
    }
  }

  var period: Int {
    if offline { return 1 }
    switch kind {
    case .load: return ObidokState.loadPeriod[level - 1]
    case .task(.catalog): return 4
    default: return 1
    }
  }

  /// Seconds into the animation. The approved sheet froze every state at t = 0.55.
  var time: Double {
    let fps = framesPerSecond
    return fps > 0 ? Double(frame) / Double(fps) : 0.55
  }

  /// The frame the approved sheet shows for this state (t = 0.55).
  var sheetFrame: ObidokState {
    var copy = self
    let fps = framesPerSecond
    copy.frame = fps > 0 ? Int((0.55 * Double(fps)).rounded(.down)) : 0
    return copy
  }

  var hasColour: Bool {
    if error { return true }
    if offline { return false }
    if case .task = kind { return true }
    return false
  }
}

/// apps/web/src/styles/tokens.css, the same values the approved sheet used:
/// --honey-600 on a light bar, --color-primary-solid (dark) on a dark one,
/// --color-error-solid light and dark.
struct ObidokPalette {
  let honey: CGColor
  let error: CGColor
  /// Only for pictures made outside the menu bar (screenshots); in the bar the template
  /// layer is tinted by AppKit.
  let ink: CGColor

  static func forAppearance(dark: Bool) -> ObidokPalette {
    dark
      ? ObidokPalette(
        honey: rgb(0xff, 0xb5, 0x1b), error: rgb(0xf4, 0x77, 0x6a),
        ink: CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.95))
      : ObidokPalette(
        honey: rgb(0xd9, 0x85, 0x08), error: rgb(0xb4, 0x23, 0x18),
        ink: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.85))
  }

  private static func rgb(_ r: Int, _ g: Int, _ b: Int) -> CGColor {
    CGColor(srgbRed: CGFloat(r) / 255, green: CGFloat(g) / 255, blue: CGFloat(b) / 255, alpha: 1)
  }
}

struct ObidokLayers {
  /// Black with alpha: ink at full strength, the idle track faded.
  let template: CGImage
  /// Honey and red, or nil when the state has no colour at all.
  let colour: CGImage?
}

/// A square RGBA buffer whose memory row 0 is the top row, drawn in y-down units.
final class ObidokCanvas {
  let size: Int
  let context: CGContext

  init(size: Int) {
    self.size = size
    context = CGContext(
      data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: size * 4,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    context.translateBy(x: 0, y: CGFloat(size))
    context.scaleBy(x: 1, y: -1)
  }

  var bytes: UnsafeMutablePointer<UInt8> {
    context.data!.assumingMemoryBound(to: UInt8.self)
  }

  func alpha(at index: Int) -> UInt8 { bytes[index * 4 + 3] }

  /// Canvas `destination-out` with another layer: whatever it covers goes.
  func knockOut(by other: ObidokCanvas) {
    let dst = bytes
    let src = other.bytes
    for i in 0..<(size * size) {
      let keep = 255 - Int(src[i * 4 + 3])
      if keep == 255 { continue }
      for channel in 0..<4 {
        dst[i * 4 + channel] = UInt8((Int(dst[i * 4 + channel]) * keep + 127) / 255)
      }
    }
  }

  func image() -> CGImage { context.makeImage()! }
}

enum ObidokRenderer {
  // MARK: - Vector (@2x and larger)

  /// Vector geometry in the 18 pt box: hexagon centre, corner radius, rounding, rim and
  /// arc weights, and the scale that maps the 16-unit glyph box into the rim.
  private static let cx: CGFloat = 9
  private static let cy: CGFloat = 9
  private static let hexRadius: CGFloat = 7.05
  private static let hexRounding: CGFloat = 1.35
  private static let rimWidth: CGFloat = 1.4
  private static let arcWidth: CGFloat = 1.9
  private static let glyphScale: CGFloat = 0.83

  private struct HexLoop {
    var points: [CGPoint]
    var lengths: [CGFloat]
    var total: CGFloat
  }

  /// Rounded regular hexagon (pointy top) as a dense polyline that starts at 12 o'clock
  /// and runs clockwise, so arc length is progress.
  /// The point `fraction` of the way from `p` towards `q`.
  private static func toward(_ p: CGPoint, _ q: CGPoint, _ fraction: CGFloat) -> CGPoint {
    CGPoint(x: p.x + (q.x - p.x) * fraction, y: p.y + (q.y - p.y) * fraction)
  }

  /// Quadratic Bézier from `a` through control `p` to `b`, at `u`.
  private static func quadratic(_ a: CGPoint, _ p: CGPoint, _ b: CGPoint, _ u: CGFloat) -> CGPoint {
    let wa: CGFloat = (1 - u) * (1 - u)
    let wp: CGFloat = 2 * (1 - u) * u
    let wb: CGFloat = u * u
    let x: CGFloat = wa * a.x + wp * p.x + wb * b.x
    let y: CGFloat = wa * a.y + wp * p.y + wb * b.y
    return CGPoint(x: x, y: y)
  }

  private static let hex: HexLoop = {
    var corners: [CGPoint] = []
    for i in 0..<6 {
      let angle: CGFloat = -CGFloat.pi / 2 + CGFloat(i) * CGFloat.pi / 3
      corners.append(CGPoint(x: cx + hexRadius * cos(angle), y: cy + hexRadius * sin(angle)))
    }
    // Tangent distance for a 120° corner.
    let tangent: CGFloat = hexRounding / tan(CGFloat.pi / 3)
    var points: [CGPoint] = []
    for i in 0..<6 {
      let p = corners[i]
      let prev = corners[(i + 5) % 6]
      let next = corners[(i + 1) % 6]
      let length: CGFloat = hypot(next.x - p.x, next.y - p.y)
      let a = toward(p, prev, tangent / length)
      let b = toward(p, next, tangent / length)
      for s in 0...8 { points.append(quadratic(a, p, b, CGFloat(s) / 8)) }
    }
    // Start at the top corner's midpoint (sample 4 of corner 0).
    var loop = Array(points[4...]) + Array(points[..<4])
    loop.append(loop[0])
    var lengths: [CGFloat] = [0]
    for i in 1..<loop.count {
      lengths.append(lengths[i - 1] + hypot(loop[i].x - loop[i - 1].x, loop[i].y - loop[i - 1].y))
    }
    return HexLoop(points: loop, lengths: lengths, total: lengths[lengths.count - 1])
  }()

  /// Strokes the part of the rim from fraction `start` for `length`, wrapping past 12.
  private static func strokeRim(_ c: CGContext, width: CGFloat, start: Double, length: Double) {
    c.setLineWidth(width)
    c.setLineCap(.round)
    c.setLineJoin(.round)
    let h = hex
    if length >= 0.999 {
      c.beginPath()
      c.move(to: h.points[0])
      for point in h.points.dropFirst() { c.addLine(to: point) }
      c.closePath()
      c.strokePath()
      return
    }
    let s0 = CGFloat((start.truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1)) * h.total
    let s1 = s0 + CGFloat(length) * h.total
    let parts: [(CGFloat, CGFloat)] = s1 <= h.total ? [(s0, s1)] : [(s0, h.total), (0, s1 - h.total)]
    for (from, to) in parts {
      c.beginPath()
      var started = false
      for i in 1..<h.points.count {
        let c0 = h.lengths[i - 1]
        let c1 = h.lengths[i]
        if c1 < from || c0 > to { continue }
        let p0 = h.points[i - 1]
        let p1 = h.points[i]
        let segment = c1 - c0 == 0 ? 1 : c1 - c0
        let ua = max(0, (from - c0) / segment)
        let ub = min(1, (to - c0) / segment)
        let a = CGPoint(x: p0.x + (p1.x - p0.x) * ua, y: p0.y + (p1.y - p0.y) * ua)
        let b = CGPoint(x: p0.x + (p1.x - p0.x) * ub, y: p0.y + (p1.y - p0.y) * ub)
        if !started {
          c.move(to: a)
          started = true
        }
        c.addLine(to: b)
      }
      c.strokePath()
    }
  }

  /// Closed polygon with rounded corners (canvas `arcTo` through each vertex).
  private static func roundedPolygon(_ p: CGMutablePath, _ points: [CGPoint], radius: CGFloat) {
    let n = points.count
    let last = points[n - 1]
    p.move(to: CGPoint(x: (last.x + points[0].x) / 2, y: (last.y + points[0].y) / 2))
    for i in 0..<n {
      p.addArc(tangent1End: points[i], tangent2End: points[(i + 1) % n], radius: radius)
    }
    p.closeSubpath()
  }

  private enum VectorGlyph {
    case s, transcription, conversion, compression, catalog, flat
  }

  private static func glyph(for task: ObidokTask) -> VectorGlyph {
    switch task {
    case .transcription: .transcription
    case .compression: .compression
    case .conversion: .conversion
    case .catalog: .catalog
    }
  }

  private static func stroke(_ c: CGContext, width: CGFloat, _ build: (CGMutablePath) -> Void) {
    let path = CGMutablePath()
    build(path)
    c.setLineWidth(width)
    c.setLineCap(.round)
    c.setLineJoin(.round)
    c.addPath(path)
    c.strokePath()
  }

  private static func line(_ p: CGMutablePath, _ points: [(CGFloat, CGFloat)]) {
    p.move(to: CGPoint(x: points[0].0, y: points[0].1))
    for point in points.dropFirst() { p.addLine(to: CGPoint(x: point.0, y: point.1)) }
  }

  /// Draws a glyph in the 16-unit box centred on (8, 8). A catalog square numbered `lit`
  /// (clockwise from top-left) goes to `litContext` instead.
  private static func drawGlyph(
    _ glyph: VectorGlyph, in c: CGContext, lit: Int = -1, litContext: CGContext? = nil
  ) {
    let contexts = [c] + (litContext.map { [$0] } ?? [])
    for context in contexts {
      context.saveGState()
      context.translateBy(x: cx, y: cy)
      context.scaleBy(x: glyphScale, y: glyphScale)
      context.translateBy(x: -8, y: -8)
    }
    defer { contexts.forEach { $0.restoreGState() } }
    switch glyph {
    case .s:
      stroke(c, width: 2.0) { p in
        p.move(to: CGPoint(x: 10.55, y: 5))
        p.addLine(to: CGPoint(x: 6.6, y: 5))
        p.addArc(tangent1End: CGPoint(x: 5.1, y: 5), tangent2End: CGPoint(x: 5.1, y: 6.5), radius: 1.5)
        p.addLine(to: CGPoint(x: 5.1, y: 6.5))
        p.addArc(tangent1End: CGPoint(x: 5.1, y: 8), tangent2End: CGPoint(x: 6.6, y: 8), radius: 1.5)
        p.addLine(to: CGPoint(x: 9.4, y: 8))
        p.addArc(tangent1End: CGPoint(x: 10.9, y: 8), tangent2End: CGPoint(x: 10.9, y: 9.5), radius: 1.5)
        p.addLine(to: CGPoint(x: 10.9, y: 9.5))
        p.addArc(tangent1End: CGPoint(x: 10.9, y: 11), tangent2End: CGPoint(x: 9.4, y: 11), radius: 1.5)
        p.addLine(to: CGPoint(x: 5.45, y: 11))
      }
    case .transcription:
      stroke(c, width: 1.7) { p in
        line(p, [(5.4, 5.3), (10.6, 5.3)])
        line(p, [(5.4, 8), (10.6, 8)])
        line(p, [(5.4, 10.7), (8.2, 10.7)])
      }
    case .conversion:
      // ⇄ : a change of format.
      stroke(c, width: 1.45) { p in
        line(p, [(4.9, 5.9), (11.0, 5.9)])
        line(p, [(9.0, 3.9), (11.0, 5.9), (9.0, 7.9)])
        line(p, [(11.1, 10.1), (5.0, 10.1)])
        line(p, [(7.0, 8.1), (5.0, 10.1), (7.0, 12.1)])
      }
    case .compression:
      // ▶|◀ : two wedges pressing towards the middle.
      let wedges = CGMutablePath()
      roundedPolygon(wedges, [CGPoint(x: 4.0, y: 5.1), CGPoint(x: 6.6, y: 8), CGPoint(x: 4.0, y: 10.9)], radius: 0.5)
      roundedPolygon(wedges, [CGPoint(x: 12.0, y: 5.1), CGPoint(x: 9.4, y: 8), CGPoint(x: 12.0, y: 10.9)], radius: 0.5)
      c.setLineWidth(0.8)
      c.setLineCap(.round)
      c.setLineJoin(.round)
      c.addPath(wedges)
      c.drawPath(using: .fillStroke)
      stroke(c, width: 1.25) { p in line(p, [(8, 4.6), (8, 11.4)]) }
    case .catalog:
      let corners: [(CGFloat, CGFloat)] = [(4.9, 4.9), (8.7, 4.9), (8.7, 8.7), (4.9, 8.7)]
      let side: CGFloat = 2.4
      for (index, (x, y)) in corners.enumerated() {
        let target = index == lit ? (litContext ?? c) : c
        let square = CGMutablePath()
        roundedPolygon(
          square,
          [CGPoint(x: x, y: y), CGPoint(x: x + side, y: y), CGPoint(x: x + side, y: y + side), CGPoint(x: x, y: y + side)],
          radius: 0.55)
        target.addPath(square)
        target.fillPath()
      }
    case .flat:
      stroke(c, width: 1.6) { p in line(p, [(5.2, 8), (10.8, 8)]) }
    }
  }

  static func vector(_ state: ObidokState, pixels: Int, dark: Bool) -> ObidokLayers {
    let palette = ObidokPalette.forAppearance(dark: dark)
    let ink = ObidokCanvas(size: pixels)
    let fade = ObidokCanvas(size: pixels)
    let colour = ObidokCanvas(size: pixels)
    let scale = CGFloat(pixels) / 18
    for layer in [ink, fade] {
      layer.context.scaleBy(x: scale, y: scale)
      layer.context.setFillColor(CGColor(gray: 0, alpha: 1))
      layer.context.setStrokeColor(CGColor(gray: 0, alpha: 1))
    }
    colour.context.scaleBy(x: scale, y: scale)
    colour.context.setFillColor(palette.honey)
    colour.context.setStrokeColor(palette.honey)

    let t = state.time
    if state.offline {
      strokeRim(fade.context, width: rimWidth, start: 0, length: 1)
      drawGlyph(.flat, in: ink.context)
    } else {
      switch state.kind {
      case .idle:
        strokeRim(ink.context, width: rimWidth, start: 0, length: 1)
        drawGlyph(.s, in: ink.context)
      case .load:
        let level = state.level
        let fps = Double(ObidokState.loadFPS[level - 1])
        let quantised = (t * fps).rounded(.down) / fps
        let length = [0.2, 0.34, 0.5][level - 1]
        let position = (quantised * [0.35, 0.5, 0.75][level - 1]).truncatingRemainder(dividingBy: 1)
        strokeRim(fade.context, width: rimWidth, start: 0, length: 1)
        strokeRim(ink.context, width: rimWidth, start: position, length: length)
        drawGlyph(.s, in: ink.context)
      case .task(let task):
        let progress = max(0.025, Double(state.progress) / 100)
        strokeRim(fade.context, width: rimWidth, start: 0, length: 1)
        strokeRim(colour.context, width: arcWidth, start: 0, length: progress)
        let lit = task == .catalog ? Int((t * 4).rounded(.down)) % 4 : -1
        drawGlyph(glyph(for: task), in: ink.context, lit: lit, litContext: lit >= 0 ? colour.context : nil)
      }
    }
    // The honey arc sits over the faint track: clear the track under it, and under the ink.
    fade.knockOut(by: colour)
    fade.knockOut(by: ink)

    if state.error {
      let centre = CGPoint(x: 14.9, y: 3.45)
      let radius: CGFloat = 2.45
      let gap: CGFloat = 1.05
      for layer in [ink, fade, colour] {
        layer.context.saveGState()
        layer.context.setBlendMode(.destinationOut)
        layer.context.setFillColor(CGColor(gray: 0, alpha: 1))
        layer.context.fillEllipse(in: CGRect(
          x: centre.x - radius - gap, y: centre.y - radius - gap,
          width: 2 * (radius + gap), height: 2 * (radius + gap)))
        layer.context.restoreGState()
      }
      colour.context.setFillColor(palette.error)
      colour.context.fillEllipse(in: CGRect(
        x: centre.x - radius, y: centre.y - radius, width: 2 * radius, height: 2 * radius))
    }

    let template = templateComposite(ink: ink, fade: fade, fadedAlpha: 0.34)
    return ObidokLayers(template: template, colour: state.hasColour ? colour.image() : nil)
  }

  /// Canvas `tint(fade, ink, 0.34); tint(ink, ink, 1)` with black ink: what a template
  /// image is made of.
  private static func templateComposite(ink: ObidokCanvas, fade: ObidokCanvas, fadedAlpha: Double) -> CGImage {
    let out = ObidokCanvas(size: ink.size)
    let bytes = out.bytes
    for i in 0..<(ink.size * ink.size) {
      let a = Double(ink.alpha(at: i)) / 255
      let f = Double(fade.alpha(at: i)) / 255 * fadedAlpha
      let combined = a + f * (1 - a)
      bytes[i * 4 + 3] = UInt8((combined * 255).rounded())
    }
    return out.image()
  }

  // MARK: - Pixel bitmaps (@1x)

  /// Where the pixel hexagon sits in its bitmap. W/2 odd keeps every stair a clean 2-px step.
  struct PixelBox {
    let size: Int
    let x0: Int
    let y0: Int
    let width: Int
    let height: Int
    let rim: Int

    /// The 18 px menu bar at one pixel per point.
    static let menuBar = PixelBox(size: 18, x0: 2, y0: 1, width: 14, height: 16, rim: 1)
    /// 16 px: a menu item image (the Finder «Soty» root) at one pixel per point.
    static let menuItem = PixelBox(size: 16, x0: 1, y0: 0, width: 14, height: 16, rim: 1)
  }

  private struct Mask {
    let size: Int
    var bits: [Bool]

    init(_ size: Int) {
      self.size = size
      bits = Array(repeating: false, count: size * size)
    }

    func get(_ x: Int, _ y: Int) -> Bool {
      x >= 0 && y >= 0 && x < size && y < size && bits[y * size + x]
    }

    mutating func set(_ x: Int, _ y: Int) {
      if x >= 0 && y >= 0 && x < size && y < size { bits[y * size + x] = true }
    }

    mutating func rect(_ x: Int, _ y: Int, _ w: Int, _ h: Int) {
      if w <= 0 || h <= 0 { return }
      for j in 0..<h { for i in 0..<w { set(x + i, y + j) } }
    }

    func or(_ other: Mask) -> Mask {
      var out = self
      for i in bits.indices where other.bits[i] { out.bits[i] = true }
      return out
    }

    func minus(_ other: Mask) -> Mask {
      var out = self
      for i in bits.indices where other.bits[i] { out.bits[i] = false }
      return out
    }

    func filter(_ keep: (Int, Int) -> Bool) -> Mask {
      var out = Mask(size)
      for y in 0..<size { for x in 0..<size where get(x, y) && keep(x, y) { out.set(x, y) } }
      return out
    }

    func erode(_ times: Int) -> Mask {
      var current = self
      for _ in 0..<times {
        let source = current
        current = source.filter { x, y in
          source.get(x - 1, y) && source.get(x + 1, y) && source.get(x, y - 1) && source.get(x, y + 1)
        }
      }
      return current
    }
  }

  /// JavaScript's Math.round: halves go up, also below zero.
  private static func jsRound(_ value: Double) -> Int { Int((value + 0.5).rounded(.down)) }

  private static func hexMask(_ box: PixelBox) -> Mask {
    var mask = Mask(box.size)
    let halfWidth = Double(box.width) / 2
    for row in 0..<box.height {
      let i = min(row, box.height - 1 - row)
      let half = min(halfWidth, Double(1 + 2 * i))
      mask.rect(jsRound(Double(box.x0) + halfWidth - half), box.y0 + row, jsRound(2 * half), 1)
    }
    return mask
  }

  /// Clockwise fraction from 12 o'clock for pixel (x, y) around the centre.
  private static func fraction(_ x: Int, _ y: Int, _ cx: Double, _ cy: Double) -> Double {
    let angle = atan2(Double(x) + 0.5 - cx, -(Double(y) + 0.5 - cy))
    return (angle / (2 * Double.pi) + 1).truncatingRemainder(dividingBy: 1)
  }

  private static func inArc(_ f: Double, _ start: Double, _ length: Double) -> Bool {
    let d = ((f - start).truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1)
    return d < length
  }

  private static func pixelDot(_ size: Int, _ x0: Int, _ y0: Int, _ d: Int) -> Mask {
    var mask = Mask(size)
    let r = Double(d) / 2
    for i in 0..<d {
      let dy = Double(i) + 0.5 - r
      var w = jsRound(2 * max(0, r * r - dy * dy).squareRoot() + 0.35)
      if w % 2 != d % 2 { w += 1 }
      w = min(d, w)
      mask.rect(x0 + (d - w) / 2, y0 + i, w, 1)
    }
    return mask
  }

  /// Pixel glyphs as rows of on/off, from the «small» metrics (16 and 18 px boxes).
  private static func rows(_ width: Int, _ height: Int, _ on: (Int, Int) -> Bool) -> [[Bool]] {
    (0..<height).map { y in (0..<width).map { x in on(x, y) } }
  }

  private static func pixelGlyph(_ glyph: VectorGlyph) -> [[Bool]] {
    switch glyph {
    case .s:
      let (w, h, sw) = (6, 8, 2)
      let r = max(1, sw / 2)
      let gap = (h - 3 * sw) / 2
      var spans: [(Int, Int)] = []
      for j in 0..<sw { spans.append((max(0, r - j), w - 1)) }
      for _ in 0..<gap { spans.append((0, sw - 1)) }
      // The spine shifts one pixel at its middle: that gives the S its diagonal.
      let mid = (sw + 1) / 2
      for j in 0..<sw {
        spans.append(j < mid ? (0, w - 1 - (j == mid - 1 ? 1 : 0)) : (j == mid ? 1 : 0, w - 1))
      }
      for _ in 0..<gap { spans.append((w - sw, w - 1)) }
      for j in 0..<sw { spans.append((0, w - 1 - max(0, r - (sw - 1 - j)))) }
      return rows(w, h) { x, y in x >= spans[y].0 && x <= spans[y].1 }
    case .transcription:
      let (w, h, sw) = (6, 8, 2)
      let g = (h - 3 * sw) / 2
      let short = jsRound(Double(w) * 0.62)
      return rows(w, h) { x, y in
        let line = y / (sw + g)
        return y % (sw + g) < sw && (line < 2 || x < short)
      }
    case .conversion:
      let (w, t, hd) = (7, 1, 2)
      let d = hd + 1
      let ys = hd
      let yb = ys + t + d
      let h = yb + t + hd
      var on = Set<Int>()
      func put(_ x: Int, _ y: Int) { on.insert(y * 64 + x) }
      for x in 0..<w { for k in 0..<t { put(x, ys + k); put(x, yb + k) } }
      for i in 1...hd {
        for k in 0..<t {
          put(w - 1 - i - k, ys - i)
          put(w - 1 - i - k, ys + t - 1 + i)  // → head
          put(i + k, yb - i)
          put(i + k, yb + t - 1 + i)  // ← head
        }
      }
      return rows(w, h) { x, y in on.contains(y * 64 + x) }
    case .compression:
      let (th, tw, t, gap) = (7, 3, 1, 1)
      let w = 2 * tw + 2 * gap + t
      let bar0 = tw + gap
      let c = Double(th - 1) / 2
      return rows(w, th) { x, y in
        let wedge = max(1, jsRound(Double(tw) * (1 - abs(Double(y) - c) / (c + 1)) + 0.001))
        if x < wedge { return true }
        if x >= bar0 && x < bar0 + t { return true }
        return x >= w - wedge
      }
    case .catalog:
      let (s, g) = (2, 2)
      let w = 2 * s + g
      return rows(w, w) { x, y in (x < s || x >= s + g) && (y < s || y >= s + g) }
    case .flat:
      return rows(6, 1) { _, _ in true }
    }
  }

  private static func glyphMask(
    _ glyph: VectorGlyph, size: Int, cx: Double, cy: Double, lit: Int = -1
  ) -> (mask: Mask, lit: Mask) {
    let rows = pixelGlyph(glyph)
    let h = rows.count
    let w = rows[0].count
    var mask = Mask(size)
    var litMask = Mask(size)
    let x0 = jsRound(cx - Double(w) / 2)
    let y0 = jsRound(cy - Double(h) / 2)
    for (y, row) in rows.enumerated() {
      for (x, on) in row.enumerated() where on {
        // Catalog squares are numbered clockwise from top-left.
        let quadrant =
          Double(y) < Double(h) / 2
          ? (Double(x) < Double(w) / 2 ? 0 : 1)
          : (Double(x) < Double(w) / 2 ? 3 : 2)
        if lit >= 0 && quadrant == lit {
          litMask.set(x0 + x, y0 + y)
        } else {
          mask.set(x0 + x, y0 + y)
        }
      }
    }
    return (mask, litMask)
  }

  static func bitmap(_ state: ObidokState, box: PixelBox, dark: Bool) -> ObidokLayers {
    let palette = ObidokPalette.forAppearance(dark: dark)
    let size = box.size
    let shape = hexMask(box)
    let rim = shape.minus(shape.erode(box.rim))
    let cx = Double(box.x0) + Double(box.width) / 2
    let cy = Double(box.y0) + Double(box.height) / 2
    func arc(_ start: Double, _ length: Double) -> Mask {
      rim.filter { x, y in inArc(fraction(x, y, cx, cy), start, length) }
    }
    var ink = Mask(size)
    var faded = Mask(size)
    var honey = Mask(size)
    var error = Mask(size)
    let t = state.time

    if state.offline {
      faded = rim
      ink = glyphMask(.flat, size: size, cx: cx, cy: cy).mask
    } else {
      switch state.kind {
      case .idle:
        ink = rim.or(glyphMask(.s, size: size, cx: cx, cy: cy).mask)
      case .load:
        let level = state.level
        let fps = Double(ObidokState.loadFPS[level - 1])
        let quantised = (t * fps).rounded(.down) / fps
        let length = [0.2, 0.34, 0.5][level - 1]
        let position = (quantised * [0.35, 0.5, 0.75][level - 1]).truncatingRemainder(dividingBy: 1)
        let segment = arc(position, length)
        faded = rim.minus(segment)
        ink = segment.or(glyphMask(.s, size: size, cx: cx, cy: cy).mask)
      case .task(let task):
        let progress = max(0.03, Double(state.progress) / 100)
        let segment = arc(0, progress)
        let lit = task == .catalog ? Int((t * 4).rounded(.down)) % 4 : -1
        let g = glyphMask(glyph(for: task), size: size, cx: cx, cy: cy, lit: lit)
        faded = rim.minus(segment)
        honey = segment.or(g.lit)
        ink = g.mask
      }
    }
    if state.error {
      let d = size <= 18 ? 5 : jsRound(Double(size) * 0.3)
      let ring = size <= 20 ? 1 : 2
      let x0 = box.x0 + box.width - d + 1
      let y0 = box.y0
      let cut = pixelDot(size, x0 - ring, y0 - ring, d + 2 * ring)
      ink = ink.minus(cut)
      honey = honey.minus(cut)
      faded = faded.minus(cut)
      error = pixelDot(size, x0, y0, d)
    }

    let template = ObidokCanvas(size: size)
    let colour = ObidokCanvas(size: size)
    let tb = template.bytes
    let cb = colour.bytes
    let honeyBytes = premultiplied(palette.honey)
    let errorBytes = premultiplied(palette.error)
    for i in 0..<(size * size) {
      if ink.bits[i] {
        tb[i * 4 + 3] = 255
      } else if faded.bits[i] {
        tb[i * 4 + 3] = 102  // 0.4: the pixel track reads fainter than the vector one needs
      }
      let paint = error.bits[i] ? errorBytes : honey.bits[i] ? honeyBytes : nil
      if let paint { for channel in 0..<4 { cb[i * 4 + channel] = paint[channel] } }
    }
    return ObidokLayers(template: template.image(), colour: state.hasColour ? colour.image() : nil)
  }

  private static func premultiplied(_ colour: CGColor) -> [UInt8] {
    let c = colour.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil)?.components
      ?? [0, 0, 0, 1]
    let a = c.count > 3 ? c[3] : 1
    return [c[0] * a, c[1] * a, c[2] * a, a].map { UInt8(($0 * 255).rounded()) }
  }

  // MARK: - NSImage assembly

  private static func image(points: CGFloat, representations: [CGImage], template: Bool) -> NSImage {
    let image = NSImage(size: NSSize(width: points, height: points))
    for cgImage in representations {
      let rep = NSBitmapImageRep(cgImage: cgImage)
      rep.size = image.size
      image.addRepresentation(rep)
    }
    image.isTemplate = template
    return image
  }

  /// The 18 pt menu-bar pair: the pixel bitmap for 1x screens and the vector for 2x.
  static func statusImages(_ state: ObidokState, dark: Bool) -> (template: NSImage, colour: NSImage?) {
    let low = bitmap(state, box: .menuBar, dark: dark)
    let high = vector(state, pixels: 36, dark: dark)
    let template = image(points: 18, representations: [low.template, high.template], template: true)
    guard let lowColour = low.colour, let highColour = high.colour else { return (template, nil) }
    return (template, image(points: 18, representations: [lowColour, highColour], template: false))
  }
}
