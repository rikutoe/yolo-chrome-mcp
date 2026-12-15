import CoreGraphics
import Foundation
// Prints owner pids of on-screen normal windows, front to back.
let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] ?? []
var out: [String] = []
for w in list {
  guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0 else { continue }
  let pid = w[kCGWindowOwnerPID as String] as? Int ?? 0
  let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
  let h = b["Height"] as? Double ?? 0
  if h < 100 { continue }
  out.append(String(pid))
}
print(out.joined(separator: " "))
