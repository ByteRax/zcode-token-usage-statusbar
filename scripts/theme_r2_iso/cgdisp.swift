// Read-only display enumeration: [{index (1-based for screencapture -D), id, bounds:{X,Y,Width,Height}}]
// CGGetActiveDisplayList returns empty on this host (dislets reports asleep); online list matches
// what screencapture -D actually serves.
import CoreGraphics
import Foundation
let maxDisplays: UInt32 = 16
var ids = [CGDirectDisplayID](repeating: 0, count: Int(maxDisplays))
var count: UInt32 = 0
guard CGGetOnlineDisplayList(maxDisplays, &ids, &count) == CGError.success else { exit(1) }
var arr: [[String: Any]] = []
for (i, d) in ids.prefix(Int(count)).enumerated() {
    let b = CGDisplayBounds(d)
    arr.append(["index": i + 1, "id": Int(d),
                "bounds": ["X": Int(b.origin.x), "Y": Int(b.origin.y),
                           "Width": Int(b.width), "Height": Int(b.height)]])
}
if let data = try? JSONSerialization.data(withJSONObject: arr) {
    FileHandle.standardOutput.write(data)
}
