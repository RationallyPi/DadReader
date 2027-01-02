// Drags with the right mouse button. Usage: swift right_drag.swift x1 y1 x2 y2
import CoreGraphics
import Foundation

let n = CommandLine.arguments.dropFirst().compactMap { Double($0) }
func post(_ type: CGEventType, _ x: Double, _ y: Double) {
  CGEvent(
    mouseEventSource: nil, mouseType: type, mouseCursorPosition: CGPoint(x: x, y: y),
    mouseButton: .right)?.post(tap: .cghidEventTap)
  usleep(30_000)
}
post(.mouseMoved, n[0], n[1])
post(.rightMouseDown, n[0], n[1])
for i in 1...12 {
  let t = Double(i) / 12
  post(.rightMouseDragged, n[0] + (n[2] - n[0]) * t, n[1] + (n[3] - n[1]) * t)
}
post(.rightMouseUp, n[2], n[3])
