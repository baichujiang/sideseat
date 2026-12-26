// macOS only. Convert the private Chromium capture to a silent H.264 demo.
// Never send raw captures, logs, or unreviewed output to a public channel.
import AppKit
import AVFoundation
import Foundation

struct Clip: Decodable {
    let title: String
    let label: String
    let seconds: Double
    let frames: [Frame]
    struct Frame: Decodable {
        let file: String
        let duration: Double
    }
}

guard CommandLine.arguments.count == 3 else {
    fatalError("Usage: swift render-weekly-demo.swift <capture-directory> <new-output.mp4>")
}
let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let clips = try JSONDecoder().decode([Clip].self, from: Data(contentsOf: folder.appendingPathComponent("clips.json")))
guard clips.last?.title == "第二场也约好了" else { fatalError("Incomplete recording") }
let output = URL(fileURLWithPath: CommandLine.arguments[2])
guard !FileManager.default.fileExists(atPath: output.path) else { fatalError("Output already exists") }
let writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
let width = 1080, height = 1920
let stream = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264,
    AVVideoWidthKey: width, AVVideoHeightKey: height,
    AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: 3_000_000, AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
        AVVideoMaxKeyFrameIntervalKey: 40, AVVideoAllowFrameReorderingKey: false
    ]
])
let pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: stream, sourcePixelBufferAttributes: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
    kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height
])
writer.add(stream)
guard writer.startWriting() else { fatalError("Video encoding unavailable") }
writer.startSession(atSourceTime: .zero)
let dark = NSColor(srgbRed: 0.12, green: 0.21, blue: 0.16, alpha: 1)
let paper = NSColor(srgbRed: 0.96, green: 0.97, blue: 0.92, alpha: 1)
let orange = NSColor(srgbRed: 0.92, green: 0.45, blue: 0.24, alpha: 1)
let panel = CGRect(x: 165, y: 107, width: 750, height: 1623)
let logo = NSImage(contentsOfFile: "public/icons/app-icon.png")
let total = clips.reduce(0.0) { $0 + $1.seconds }

func text(_ string: String, _ origin: CGPoint, _ size: CGFloat, _ weight: NSFont.Weight, _ color: NSColor, right: Bool = false) {
    let value = NSAttributedString(string: string, attributes: [.font: NSFont.systemFont(ofSize: size, weight: weight),
                                                              .foregroundColor: color])
    let x = right ? origin.x - value.size().width : origin.x
    value.draw(at: CGPoint(x: x, y: origin.y))
}

func render(_ image: NSImage, _ scene: Clip, _ progress: CGFloat) -> CVPixelBuffer {
    var optional: CVPixelBuffer?
    guard let pool = pixels.pixelBufferPool,
          CVPixelBufferPoolCreatePixelBuffer(nil, pool, &optional) == kCVReturnSuccess, let buffer = optional else {
        fatalError("Unable to allocate video buffer")
    }
    CVPixelBufferLockBaseAddress(buffer, [])
    defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    let bitmap = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
    guard let graphics = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height,
                                   bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
                                   space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: bitmap) else { fatalError("Missing context") }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: graphics, flipped: false)
    defer { NSGraphicsContext.restoreGraphicsState() }
    graphics.setFillColor(dark.cgColor)
    graphics.fill(CGRect(x: 0, y: 0, width: width, height: height))
    logo?.draw(in: CGRect(x: panel.minX, y: 1825, width: 53, height: 53))
    text("SideSeat", CGPoint(x: panel.minX + 68, y: 1827), 38, .bold, paper)
    text(scene.label, CGPoint(x: panel.maxX, y: 1833), 28, .medium, paper, right: true)
    text(scene.title, CGPoint(x: panel.minX, y: 1754), 46, .semibold, paper)
    graphics.saveGState()
    NSBezierPath(roundedRect: panel, xRadius: 28, yRadius: 28).addClip()
    NSGraphicsContext.current?.imageInterpolation = .high
    image.draw(in: panel)
    graphics.restoreGState()
    graphics.setFillColor(orange.cgColor)
    graphics.fill(CGRect(x: 0, y: 0, width: progress * 1080, height: 10))
    text("手机网页实录", CGPoint(x: panel.minX, y: 40), 28, .medium, paper)
    text("本机测试权益，未真实扣款", CGPoint(x: panel.maxX, y: 40), 28, .medium, paper, right: true)
    return buffer
}

var seconds = 0.0
var lastTick: Int64 = -1
let fps: Int32 = 24
for scene in clips {
    for frame in scene.frames {
        let tick = Int64((seconds * Double(fps)).rounded())
        defer { seconds += frame.duration }
        guard tick > lastTick else { continue }
        lastTick = tick
        autoreleasepool {
            guard let image = NSImage(contentsOf: folder.appendingPathComponent(frame.file)) else { fatalError("Missing frame") }
            while !stream.isReadyForMoreMediaData {
                if writer.status == .failed { fatalError(writer.error?.localizedDescription ?? "Video writer failed") }
                Thread.sleep(forTimeInterval: 0.01)
            }
            let buffer = render(image, scene, seconds / total)
            guard pixels.append(buffer, withPresentationTime: CMTime(value: tick, timescale: fps)) else {
                fatalError(writer.error?.localizedDescription ?? "Unable to write video frame")
            }
        }
    }
}
writer.endSession(atSourceTime: CMTime(seconds: total, preferredTimescale: 600))
stream.markAsFinished()
let finished = DispatchSemaphore(value: 0)
writer.finishWriting { finished.signal() }
finished.wait()
guard writer.status == .completed else { fatalError(writer.error?.localizedDescription ?? "Failed to write video") }
print("H.264 MP4, \(width) × \(height), \(total) seconds, \(clips.count) browser clips.")
