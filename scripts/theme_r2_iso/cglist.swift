// Read-only CGWindowList query for the isolated-instance screenshot channel.
// Prints a JSON array of on-screen, non-desktop windows:
//   [{id, ownerPid, layer, ownerName, name, bounds:{X,Y,Width,Height}}]
// No TCC prompt (window list metadata only); capture itself is done by screencapture(1).
import CoreGraphics
import Foundation
let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
if let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] {
    let arr: [[String: Any]] = list.compactMap { w in
        guard let pid = w[kCGWindowOwnerPID as String] as? Int,
              let num = w[kCGWindowNumber as String] as? Int,
              let layer = w[kCGWindowLayer as String] as? Int else { return nil }
        var b: [String: Any] = [:]
        if let bd = w[kCGWindowBounds as String] as? [String: Any] { b = bd }
        return ["id": num, "ownerPid": pid, "layer": layer,
                "ownerName": (w[kCGWindowOwnerName as String] as? String) ?? "",
                "name": (w[kCGWindowName as String] as? String) ?? "",
                "bounds": b]
    }
    if let data = try? JSONSerialization.data(withJSONObject: arr) {
        FileHandle.standardOutput.write(data)
    }
}
