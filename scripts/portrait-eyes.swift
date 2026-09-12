// Detect the face box and eye centres of each portrait with Apple Vision (no network, no third-party deps).
// Usage: swift scripts/portrait-eyes.swift <image>... → JSON lines {file, face:[x,y,w,h], eyes:[[x,y],[x,y]]} normalised to the image.
import Foundation
import Vision
import CoreGraphics
import ImageIO

func detect(_ path: String) -> String {
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return "{\"file\":\"\(path)\",\"error\":\"unreadable\"}" }
    let request = VNDetectFaceLandmarksRequest()
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    do { try handler.perform([request]) } catch { return "{\"file\":\"\(path)\",\"error\":\"\(error)\"}" }
    guard let faces = request.results, let face = faces.max(by: { $0.boundingBox.width < $1.boundingBox.width }) else {
        return "{\"file\":\"\(path)\",\"error\":\"no_face\"}"
    }
    let b = face.boundingBox // Vision: origin bottom-left, normalised
    func norm(_ region: VNFaceLandmarkRegion2D?) -> [Double]? {
        guard let region = region, region.pointCount > 0 else { return nil }
        var sx = 0.0, sy = 0.0
        for p in region.normalizedPoints { sx += Double(p.x); sy += Double(p.y) }
        let n = Double(region.pointCount)
        let x = Double(b.origin.x) + (sx / n) * Double(b.width)
        let y = Double(b.origin.y) + (sy / n) * Double(b.height)
        return [x, 1 - y]
    }
    let left = norm(face.landmarks?.leftEye) ?? [Double(b.origin.x + b.width * 0.3), 1 - Double(b.origin.y + b.height * 0.6)]
    let right = norm(face.landmarks?.rightEye) ?? [Double(b.origin.x + b.width * 0.7), 1 - Double(b.origin.y + b.height * 0.6)]
    let faceBox = [Double(b.origin.x), 1 - Double(b.origin.y + b.height), Double(b.width), Double(b.height)]
    let fmt = { (v: [Double]) in "[" + v.map { String(format: "%.4f", $0) }.joined(separator: ",") + "]" }
    return "{\"file\":\"\(path)\",\"face\":\(fmt(faceBox)),\"eyes\":[\(fmt(left)),\(fmt(right))]}"
}
for path in CommandLine.arguments.dropFirst() { print(detect(path)) }
